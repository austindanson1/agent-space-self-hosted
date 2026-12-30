import Foundation
import UserNotifications

// IDs are scoped to a device, an immutable request and its current decision.
// Notification Center gets no capability, file path, device key or action URL.
struct ApprovalNotice: Decodable, Equatable {
  let id: String
  let lane: String
  let task: String
  let sender: String
  let audience: Int
  let preview: String
  var build: Bool? = nil
  var account: Bool? = nil

  static let prefix = "friends.approval."
  static let categoryID = "friends.request"
  static let allowID = "friends.allowOnce"

  static var category: UNNotificationCategory {
    let allow = UNNotificationAction(
      identifier: allowID, title: "Allow once", options: [.authenticationRequired])
    return UNNotificationCategory(
      identifier: categoryID, actions: [allow], intentIdentifiers: [],
      hiddenPreviewsBodyPlaceholder: "A request needs approval.", options: [])
  }

  var notification: UNNotificationRequest {
    let content = UNMutableNotificationContent()
    if account == true {
      content.title = "Let \(sender) use this Codex account?"
      content.subtitle = "Sign-in changed · Files & tools · Private reply"
    } else if build == true {
      content.title = "Allow a build for \(sender)?"
      content.subtitle = "Write in a work folder · Private reply"
    } else {
      content.title = "\(sender) wants to use your Codex"
      content.subtitle =
        audience == 2
        ? "Files & tools · Private reply" : "Files & tools · Review reply to group of \(audience)"
    }
    content.body = preview
    content.categoryIdentifier = Self.categoryID
    content.threadIdentifier = lane
    return UNNotificationRequest(identifier: Self.prefix + id, content: content, trigger: nil)
  }
}

struct ApprovalFrame: Decodable {
  let kind: String
  let enabled: Bool?
  let entries: [ApprovalNotice]?
  let id: String?
}

// Pure state transitions make a cold-start click, duplicate delegate calls and
// a dismissed notification behave exactly like a click while the app is open.
struct ApprovalInbox {
  enum Action: Equatable {
    case open(ApprovalNotice)
    case allow(String)
    case failed(ApprovalNotice)
  }
  private(set) var active: [String: ApprovalNotice] = [:]
  private(set) var presented: Set<String>
  private var processing: Set<String> = []
  private var receivedSnapshot = false
  private var deferred: [(String, String)] = []

  init(presented: Set<String>) { self.presented = presented }

  mutating func update(_ entries: [ApprovalNotice]) -> (removed: Set<String>, actions: [Action]) {
    receivedSnapshot = true
    active = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let removed = presented.subtracting(active.keys)
    presented.subtract(removed)
    processing.formIntersection(active.keys)
    let queue = deferred
    deferred = []
    var actions: [Action] = []
    for (identifier, action) in queue {
      if let event = respond(identifier, action: action) { actions.append(event) }
    }
    return (removed, actions)
  }

  mutating func respond(_ identifier: String, action: String) -> Action? {
    guard identifier.hasPrefix(ApprovalNotice.prefix),
      action == ApprovalNotice.allowID || action == UNNotificationDefaultActionIdentifier
    else { return nil }
    guard receivedSnapshot else {
      deferred.append((identifier, action))
      return nil
    }
    let id = String(identifier.dropFirst(ApprovalNotice.prefix.count))
    guard let entry = active[id] else { return nil }
    presented.insert(id)
    if action == UNNotificationDefaultActionIdentifier { return .open(entry) }
    return processing.insert(id).inserted ? .allow(id) : nil
  }

  mutating func failed(_ id: String) -> Action? {
    guard processing.remove(id) != nil, let entry = active[id] else { return nil }
    return .failed(entry)
  }

  mutating func takeNew() -> [ApprovalNotice] {
    active.values.filter { presented.insert($0.id).inserted }
  }
  mutating func deliveryFailed(_ id: String) {
    presented.remove(id)
  }
}

@MainActor
final class ApprovalNotifications: NSObject, UNUserNotificationCenterDelegate {
  private static let saved = "PresentedApprovalIDs"
  private let center = UNUserNotificationCenter.current()
  private var inbox = ApprovalInbox(
    presented: Set(UserDefaults.standard.stringArray(forKey: saved) ?? []))
  private let route: (ApprovalInbox.Action) -> Void
  private var enabled = false
  private var checking = false
  private var asked = false
  // A hidden login may deliver existing alerts, but never prompt for access.
  var mayPrompt: () -> Bool = { false }

  init(route: @escaping (ApprovalInbox.Action) -> Void) {
    self.route = route
    super.init()
    center.delegate = self
    center.setNotificationCategories([ApprovalNotice.category])
  }

  func receive(_ frame: ApprovalFrame) {
    if frame.kind == "approvalFailed", let id = frame.id, let event = inbox.failed(id) {
      route(event)
      return
    }
    guard frame.kind == "approvals", let enabled = frame.enabled, let entries = frame.entries else {
      return
    }
    self.enabled = enabled
    let changes = inbox.update(enabled ? entries : [])
    remove(changes.removed)
    remember()
    for action in changes.actions { route(action) }
    refresh()
  }

  private func remember() {
    // Retain only opaque IDs while a decision is outstanding, never a prompt.
    UserDefaults.standard.set(Array(inbox.presented), forKey: Self.saved)
  }

  private func remove(_ ids: Set<String>) {
    guard !ids.isEmpty else { return }
    let names = ids.map { ApprovalNotice.prefix + $0 }
    center.removePendingNotificationRequests(withIdentifiers: names)
    center.removeDeliveredNotifications(withIdentifiers: names)
  }

  func checkSettings(_ result: @escaping (Bool) -> Void) {
    Task {
      let settings = await center.notificationSettings()
      result(
        settings.authorizationStatus == .denied
          || (settings.authorizationStatus == .authorized && settings.alertSetting == .disabled))
    }
  }

  func refresh() {
    guard enabled, !checking else { return }
    checking = true
    Task {
      defer { checking = false }
      let settings = await center.notificationSettings()
      guard enabled else { return }
      var allowed = settings.authorizationStatus == .authorized
      if settings.authorizationStatus == .notDetermined && !asked && mayPrompt() {
        asked = true
        allowed = (try? await center.requestAuthorization(options: [.alert])) == true
      }
      guard allowed, enabled else { return }
      // An approval or cancellation may arrive during the system permission sheet.
      // Check again after each asynchronous delivery before leaving it on screen.
      var failed = Set<String>()
      while enabled {
        let batch = inbox.takeNew()
        if batch.isEmpty { break }
        for entry in batch where inbox.active[entry.id] != nil {
          do {
            try await center.add(entry.notification)
            if inbox.active[entry.id] == nil { remove([entry.id]) }
            remember()
          } catch { failed.insert(entry.id) }
        }
      }
      for id in failed { inbox.deliveryFailed(id) }
      remember()
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let identifier = notification.request.identifier
    Task { @MainActor in
      let live =
        identifier.hasPrefix(ApprovalNotice.prefix)
        && inbox.active[String(identifier.dropFirst(ApprovalNotice.prefix.count))] != nil
      completionHandler(live ? [.banner, .list] : [])
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let request = response.notification.request
    let identifier = request.identifier
    let action = response.actionIdentifier
    let category = request.content.categoryIdentifier
    Task { @MainActor in
      defer { completionHandler() }
      guard category == ApprovalNotice.categoryID,
        let event = inbox.respond(identifier, action: action)
      else { return }
      route(event)
    }
  }
}
