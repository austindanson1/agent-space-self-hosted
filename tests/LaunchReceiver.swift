// Launch only a disposable copy of the local test build. Send the system's
// login event through Launch Services without changing real Login Items.
import AppKit

@main
struct LaunchReceiver {
  @MainActor
  static func main() async throws {
    let env = ProcessInfo.processInfo.environment
    let test = URL(fileURLWithPath: CommandLine.arguments[1])
    let home = FileManager.default.homeDirectoryForCurrentUser.path
    let key = "dev.agent-space.logincheck."
    guard let id = Bundle(url: test)?.bundleIdentifier, id.hasPrefix(key),
      NSRunningApplication.runningApplications(withBundleIdentifier: id).isEmpty,
      home.hasSuffix("/" + id),
      env["AGENT_SPACE_HOME"] == home + "/state", env["HOME"] == home,
      env["CODEX_HOME"] == home + "/codex", env["AGENT_SPACE_CODEX_BIN"] == "/usr/bin/false",
      env["AGENT_SPACE_RELAY"]?.hasPrefix("ws://127.0.0.1:") == true
    else { throw CocoaError(.executableNotLoadable) }
    let options = NSWorkspace.OpenConfiguration()
    options.activates = false
    options.allowsRunningApplicationSubstitution = false
    options.addsToRecentItems = false
    options.promptsUserIfNeeded = false
    options.environment = env.merging(["CFFIXED_USER_HOME": home]) { _, target in target }
    let event = NSAppleEventDescriptor(
      eventClass: AEEventClass(kCoreEventClass), eventID: AEEventID(kAEOpenApplication),
      targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID),
      transactionID: AETransactionID(kAnyTransactionID))
    event.setParam(
      NSAppleEventDescriptor(enumCode: OSType(keyAELaunchedAsLogInItem)),
      forKeyword: AEKeyword(keyAEPropData))
    options.appleEvent = event
    let app = try await NSWorkspace.shared.openApplication(at: test, configuration: options)
    guard app.bundleIdentifier == id, app.bundleURL?.path == test.path else {
      throw CocoaError(.executableNotLoadable)
    }
    let input = Task.detached { readLine() }
    var waited = 0
    while !app.isFinishedLaunching && !app.isTerminated && waited < 150 {
      try await Task.sleep(nanoseconds: 100_000_000)
      waited += 1
    }
    let quiet =
      app.isFinishedLaunching && !app.isTerminated && !app.isActive
      && app.activationPolicy == .accessory
    FileHandle.standardOutput.write(Data((quiet ? "background\n" : "unexpected launch\n").utf8))
    if quiet { _ = await input.value }
    let stayedQuiet = !app.isTerminated && !app.isActive && app.activationPolicy == .accessory
    if !app.isTerminated { _ = app.terminate() }
    for _ in 0..<150 where !app.isTerminated {
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    guard app.isTerminated && quiet && stayedQuiet else { exit(2) }
  }
}
