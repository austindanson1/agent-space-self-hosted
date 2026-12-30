import AppKit
import ServiceManagement

@MainActor
private final class Service: LoginItemService {
  var status: SMAppService.Status = .notRegistered
  var registers = 0
  var unregisters = 0
  var fail = false
  var approval = false
  var afterRemoval: SMAppService.Status = .notRegistered
  func register() throws {
    registers += 1
    if fail { throw CocoaError(.fileWriteNoPermission) }
    status = approval ? .requiresApproval : .enabled
  }
  func unregister() throws {
    unregisters += 1
    if fail { throw CocoaError(.fileWriteNoPermission) }
    status = afterRemoval
  }
}

@main
struct BackgroundTests {
  @MainActor
  static func main() {
    func event(_ id: AEEventID = AEEventID(kAEOpenApplication)) -> NSAppleEventDescriptor {
      NSAppleEventDescriptor(
        eventClass: AEEventClass(kCoreEventClass), eventID: id, targetDescriptor: nil,
        returnID: AEReturnID(kAutoGenerateReturnID),
        transactionID: AETransactionID(kAnyTransactionID))
    }
    let login = AEKeyword(keyAELaunchedAsLogInItem)
    let start = event()
    precondition(!LaunchIntent.isLogin(nil) && !LaunchIntent.isLogin(start))
    start.setParam(NSAppleEventDescriptor(enumCode: login), forKeyword: AEKeyword(keyAEPropData))
    precondition(LaunchIntent.isLogin(start))
    let other = event()
    other.setParam(NSAppleEventDescriptor(boolean: true), forKeyword: login)
    precondition(LaunchIntent.isLogin(other))
    let reopen = event(AEEventID(kAEReopenApplication))
    reopen.setParam(NSAppleEventDescriptor(boolean: true), forKeyword: login)
    precondition(!LaunchIntent.isLogin(reopen))

    let scope = "dev.agent-space.tests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: scope)!
    defer { defaults.removePersistentDomain(forName: scope) }
    let service = Service()
    let item = LoginItem(service: service, defaults: defaults)
    precondition(item.state == .off && item.snapshot()["offer"] == "true")
    item.dismiss()
    let reopened = LoginItem(service: service, defaults: defaults)
    precondition(reopened.snapshot()["offer"] == "false" && service.registers == 0)
    item.setEnabled(true)
    item.setEnabled(true)
    precondition(item.state == .on && service.registers == 1 && !item.failed)
    service.status = .notRegistered  // removed externally
    precondition(
      item.snapshot()["offer"] == "false" && item.state == .off && service.registers == 1)
    service.approval = true
    item.setEnabled(true)
    precondition(item.state == .approval && !item.failed)
    item.setEnabled(true)
    precondition(service.registers == 2)
    service.status = .enabled
    service.fail = true
    item.setEnabled(false)
    precondition(item.failed && item.state == .on)
    service.fail = false
    item.setEnabled(false)
    item.setEnabled(false)
    precondition(!item.failed && item.state == .off && service.unregisters == 2)
    service.fail = true
    item.setEnabled(true)
    precondition(item.failed && item.state == .off)

    let missing = Service()
    missing.status = .notFound
    missing.fail = true
    let freshScope = "dev.agent-space.tests." + UUID().uuidString
    let freshDefaults = UserDefaults(suiteName: freshScope)!
    defer { freshDefaults.removePersistentDomain(forName: freshScope) }
    let fresh = LoginItem(service: missing, defaults: freshDefaults)
    precondition(fresh.state == .off && fresh.snapshot()["offer"] == "true")
    precondition(missing.registers == 0)
    fresh.setEnabled(true)
    precondition(fresh.failed && missing.registers == 1 && fresh.state != .on)
    precondition(fresh.snapshot()["offer"] == "false")
    missing.fail = false
    fresh.setEnabled(true)
    precondition(fresh.state == .on && !fresh.failed && missing.registers == 2)
    fresh.setEnabled(true)
    precondition(missing.registers == 2)
    missing.status = .notFound
    precondition(fresh.state != .on && fresh.snapshot()["offer"] == "false")
    fresh.setEnabled(false)
    precondition(missing.unregisters == 0 && !fresh.failed)
    missing.approval = true
    fresh.setEnabled(true)
    fresh.setEnabled(true)
    precondition(fresh.state == .approval && !fresh.failed && missing.registers == 3)
    missing.afterRemoval = .notFound
    fresh.setEnabled(false)
    precondition(!fresh.failed && fresh.state == .off && missing.unregisters == 1)
    let restarted = LoginItem(service: missing, defaults: freshDefaults)
    precondition(restarted.snapshot()["offer"] == "false" && missing.registers == 3)

    var wakes = 0
    let monitor = ConnectionRecovery { wakes += 1 }
    let center = NSWorkspace.shared.notificationCenter
    center.post(name: NSWorkspace.didWakeNotification, object: nil)
    center.post(name: NSWorkspace.didWakeNotification, object: nil)
    precondition(wakes == 1)
    monitor.stop()
    center.post(name: NSWorkspace.didWakeNotification, object: nil)
    precondition(wakes == 1)
    print("Launch intent, opt-in, System Settings, failure, revocation and wake checks passed")
  }
}
