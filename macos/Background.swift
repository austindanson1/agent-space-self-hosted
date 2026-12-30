import AppKit
import Network
import OSLog
import ServiceManagement

// Use the original Open Application event. Registration is a preference,
// not proof of how the app was launched: a manual open must show the inbox.
enum LaunchIntent {
  static func isLogin(_ event: NSAppleEventDescriptor?) -> Bool {
    guard let event, event.eventID == AEEventID(kAEOpenApplication) else { return false }
    let key = AEKeyword(keyAELaunchedAsLogInItem)
    return event.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == key
      || event.paramDescriptor(forKeyword: key)?.booleanValue == true
  }
}

@MainActor
protocol LoginItemService {
  var status: SMAppService.Status { get }
  func register() throws
  func unregister() throws
}

extension SMAppService: LoginItemService {}

// Only an explicit on-device choice registers the main app. Never infer a
// preference from a friend, a setup prompt, an update or a previous login.
@MainActor
final class LoginItem {
  enum State: String {
    case on, off, approval, unavailable
  }
  private static let answered = "AgentSpaceLoginChoiceMade"
  private let service: LoginItemService
  private let defaults: UserDefaults
  private(set) var failed = false

  init(service: LoginItemService = SMAppService.mainApp, defaults: UserDefaults = .standard) {
    self.service = service
    self.defaults = defaults
  }

  var state: State {
    switch service.status {
    case .enabled: return .on
    case .requiresApproval: return .approval
    // On a fresh macOS 27 install there may be no app record yet. A local
    // click can request registration. Only an enabled record confirms it.
    case .notRegistered, .notFound: return .off
    @unknown default: return .unavailable
    }
  }

  func snapshot() -> [String: String] {
    let current = state
    // If System Settings later turns it off, do not ask again.
    if current == .on || current == .approval { dismiss() }
    return [
      "op": "loginState", "state": current.rawValue,
      "offer": current == .off && !defaults.bool(forKey: Self.answered) ? "true" : "false",
    ]
  }

  func dismiss() {
    if !defaults.bool(forKey: Self.answered) { defaults.set(true, forKey: Self.answered) }
  }

  func setEnabled(_ value: Bool) {
    dismiss()
    let current = state
    failed = false
    var rejected = false
    do {
      if value && current == .off { try service.register() }
      if !value && (current == .on || current == .approval) { try service.unregister() }
    } catch {
      rejected = true
      // Record the system error code only, never a path or a user identifier.
      Logger(subsystem: "org.agentspace.selfhosted", category: "Login").error(
        "Login item change failed (code \((error as NSError).code, privacy: .public))")
    }
    // Re-read the actual decision. A missing record is an expected outcome
    // of removal, but cannot confirm a rejected change.
    switch service.status {
    case .enabled, .requiresApproval: failed = !value
    case .notRegistered: failed = value
    case .notFound: failed = value || rejected
    @unknown default: failed = true
    }
  }
}

struct Availability: Decodable {
  enum Status: String, Decodable {
    case live, connecting, busy, offline, paused, setup
    var title: String {
      switch self {
      case .live: return "Connected"
      case .connecting: return "Connecting…"
      case .busy: return "Relay busy · Retrying"
      case .offline: return "Offline · Reconnecting"
      case .paused: return "Agent paused"
      case .setup: return "Finish setup"
      }
    }
  }
  let status: Status
  let badge: Int
}

// A path monitor is event-driven. Wake can leave a superficially open
// WebSocket behind even when the interface itself hasn't changed.
@MainActor
final class ConnectionRecovery: NSObject {
  private let monitor = NWPathMonitor()
  private var previous: NWPath?
  private var last: TimeInterval?
  private let resume: () -> Void
  private var stopped = false

  init(resume: @escaping () -> Void) {
    self.resume = resume
    super.init()
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(wake),
      name: NSWorkspace.didWakeNotification, object: nil)
    monitor.pathUpdateHandler = { [weak self] path in
      DispatchQueue.main.async { self?.changed(path) }
    }
    monitor.start(queue: .main)
  }

  private func changed(_ path: NWPath) {
    defer { previous = path }
    guard let previous, path.status == .satisfied else { return }
    let interfaces: [NWInterface.InterfaceType] = [.wifi, .wiredEthernet, .cellular, .other]
    if previous.status != .satisfied
      || interfaces.contains(where: { previous.usesInterfaceType($0) != path.usesInterfaceType($0) }
      )
    {
      wake()
    }
  }

  @objc private func wake() {
    guard !stopped else { return }
    let now = Date.timeIntervalSinceReferenceDate
    if let last, now >= last && now - last < 1.5 { return }
    last = now
    resume()
  }

  func stop() {
    stopped = true
    NSWorkspace.shared.notificationCenter.removeObserver(self)
    monitor.cancel()
  }
}
