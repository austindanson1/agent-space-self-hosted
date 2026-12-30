import AppKit
import ServiceManagement
import UniformTypeIdentifiers
import WebKit

@MainActor
@main
final class Friends: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate,
  WKScriptMessageHandler
{
  private let files = FileManager.default
  private let directory = Bundle.main.resourceURL!
  private let service = Process()
  private let input = Pipe()
  private let output = Pipe()
  private var origin: String?
  private var inboxToken: String?
  private var launchInBackground = false
  private var deferredWorkFolder: String?
  private var hiddenFailure: String?
  private var login: LoginItem?
  private var loginMenu: NSMenuItem?
  private var recovery: ConnectionRecovery?
  private var connectionTitle = "Starting…"
  private var badgeCount = 0
  private var badgeUpdate: DispatchWorkItem?
  private var window: NSWindow!
  private var web: WKWebView?
  private var item: NSStatusItem?
  private var plugin: Process?
  private var quitPending = false
  private var showingFailure = false
  private var ready = false
  private var pending: [[String: String]] = []
  private var largeFrame: NSRect?
  private var capture: URL?
  private var didCapture = false
  private var testMode = false
  private var approvals: ApprovalNotifications?
  private var personalConfig = false
  private var workFolder: URL?
  private let workBookmark = "FriendsChosenWorkFolder"
  private let projectsBookmark = "FriendsChosenGitFolders"
  private var projectFolders: [String: URL] = [:]
  private var pickedProject: URL?

  static func main() {
    let app = NSApplication.shared
    let owner = Friends()
    app.delegate = owner
    withExtendedLifetime(owner) { app.run() }
  }

  func applicationWillFinishLaunching(_ notification: Notification) {
    launchInBackground = LaunchIntent.isLogin(NSAppleEventManager.shared().currentAppleEvent)
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let args = CommandLine.arguments
    if args.count == 3
      && ["--render-practice", "--render-access", "--render-handoff", "--render-group"].contains(
        args[1])
      && args[2].hasPrefix("/")
      && args[2].hasSuffix(".png")
    {
      capture = URL(fileURLWithPath: args[2])
      NSApp.setActivationPolicy(.prohibited)
    }
    testMode = capture != nil || args.contains("--practice")
    launchInBackground =
      !testMode && pending.isEmpty
      && (launchInBackground
        || LaunchIntent.isLogin(NSAppleEventManager.shared().currentAppleEvent))
    if !testMode {
      if isOwnerProfile { login = LoginItem() }
      approvals = ApprovalNotifications { [weak self] action in
        guard let self, !self.quitPending, !self.showingFailure else { return }
        switch action {
        case .allow(let id):
          guard id.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return }
          do {
            try self.input.fileHandleForWriting.write(contentsOf: Data("allow-once \(id)\n".utf8))
          } catch { self.show() }
        case .open(let notice), .failed(let notice):
          self.show()
          self.tell([
            "op": "approval", "id": notice.lane, "task": notice.task,
            "error": action == .failed(notice) ? "true" : "false",
          ])
        }
      }
      approvals?.mayPrompt = { [weak self] in
        NSApp.isActive && self?.window?.isKeyWindow == true
      }
    }
    personalConfig =
      Bundle.main.object(forInfoDictionaryKey: "FriendsUseHostPolicy") as? Bool == true
    let size = NSSize(width: 1160, height: capture == nil ? 760 : 852)
    window = NSWindow(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
    )
    window.title = testMode ? "Agent Space · Practice" : "Agent Space"
    window.appearance = NSAppearance(named: .darkAqua)
    window.backgroundColor = NSColor(srgbRed: 0.02, green: 0.025, blue: 0.034, alpha: 1)
    window.titlebarAppearsTransparent = true
    window.minSize = NSSize(width: 380, height: 505)
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.delegate = self
    window.center()
    if capture == nil {
      buildMenus()
      if !testMode { window.setFrameAutosaveName("Friends companion") }
      if !launchInBackground { show() }
    }
    let loader = NSProgressIndicator()
    loader.style = .spinning
    loader.controlSize = .regular
    loader.sizeToFit()
    loader.translatesAutoresizingMaskIntoConstraints = false
    if let content = window.contentView {
      content.addSubview(loader)
      NSLayoutConstraint.activate([
        loader.centerXAnchor.constraint(equalTo: content.centerXAnchor),
        loader.centerYAnchor.constraint(equalTo: content.centerYAnchor),
      ])
    }
    if window.isVisible { loader.startAnimation(nil) }
    if personalConfig, capture == nil,
      let path = Bundle.main.object(forInfoDictionaryKey: "FriendsBuildTemp") as? String
    {
      selectWorkFolder(path)
    } else {
      beginService()
    }
  }

  // An administrator may build a profile that uses a dedicated external
  // folder. Ask for exactly that directory before starting the child. The
  // normal distributable uses the system's temporary directory.
  private func selectWorkFolder(_ path: String) {
    let location = URL(fileURLWithPath: path, isDirectory: true)
    let defaults = UserDefaults.standard
    var stale = false
    if let saved = defaults.data(forKey: workBookmark),
      let restored = try? URL(
        resolvingBookmarkData: saved,
        options: [.withSecurityScope, .withoutUI, .withoutMounting],
        relativeTo: nil, bookmarkDataIsStale: &stale),
      !stale, restored.path == location.path, restored.startAccessingSecurityScopedResource()
    {
      workFolder = restored
      beginService()
      return
    }
    guard window.isVisible else {
      deferredWorkFolder = path
      setStatus("Choose work folder")
      return
    }
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = false
    panel.resolvesAliases = false
    panel.allowsMultipleSelection = false
    panel.prompt = "Use Folder"
    panel.message =
      "Use “" + location.lastPathComponent
      + "” for temporary agent work and tests. This doesn’t share the folder with friends."
    panel.directoryURL = location
    panel.beginSheetModal(for: window) { [weak self] result in
      guard let self else { return }
      guard result == .OK, let url = panel.url else {
        NSApp.terminate(nil)
        return
      }
      guard url.path == location.path else {
        self.failed("Choose the configured work folder. No other location was used.")
        return
      }
      if url.startAccessingSecurityScopedResource() { self.workFolder = url }
      if let data = try? url.bookmarkData(
        options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
      {
        defaults.set(data, forKey: self.workBookmark)
      }
      self.beginService()
    }
  }

  func applicationWillTerminate(_ notification: Notification) {
    recovery?.stop()
    badgeUpdate?.cancel()
    workFolder?.stopAccessingSecurityScopedResource()
    for folder in projectFolders.values { folder.stopAccessingSecurityScopedResource() }
  }
  func applicationDidBecomeActive(_ notification: Notification) {
    approvals?.refresh()
    syncLogin()
  }

  func windowDidBecomeKey(_ notification: Notification) {
    approvals?.refresh()
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    guard !testMode else { return true }
    guard sender.attachedSheet == nil else { return false }
    sender.orderOut(nil)
    NSApp.setActivationPolicy(.accessory)
    return false
  }

  // Persist only security-scoped bookmarks obtained from a panel selection
  // followed by a successful local project connection. Remote labels, URLs
  // typed in a text field, and cancelled selections cannot mint bookmarks.
  private var isOwnerProfile: Bool {
    !testMode && ProcessInfo.processInfo.environment["AGENT_SPACE_HOME"] == nil
  }
  private func saveProjectFolders(_ current: [String: String]) {
    guard isOwnerProfile else { return }
    let defaults = UserDefaults.standard
    var saved = defaults.dictionary(forKey: projectsBookmark) as? [String: [String: Any]] ?? [:]
    var changed = false
    for (version, item) in saved {
      guard let path = item["path"] as? String, current[version] == path else {
        saved.removeValue(forKey: version)
        projectFolders.removeValue(forKey: version)?.stopAccessingSecurityScopedResource()
        changed = true
        continue
      }
    }
    if let selected = pickedProject,
      let match = current.first(where: { $0.value == selected.path }),
      UUID(uuidString: match.key) != nil
    {
      pickedProject = nil
      if let data = try? selected.bookmarkData(
        options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
      {
        saved[match.key] = ["path": selected.path, "data": data]
        changed = true
      }
    }
    if changed { defaults.set(saved, forKey: projectsBookmark) }
  }
  private func restoreProjectFolders() {
    guard isOwnerProfile,
      let saved = UserDefaults.standard.dictionary(forKey: projectsBookmark)
        as? [String: [String: Any]]
    else { return }
    for (version, item) in saved {
      var stale = false
      guard UUID(uuidString: version) != nil,
        let data = item["data"] as? Data, let path = item["path"] as? String,
        let folder = try? URL(
          resolvingBookmarkData: data, options: [.withSecurityScope, .withoutUI, .withoutMounting],
          relativeTo: nil, bookmarkDataIsStale: &stale),
        !stale, folder.path == path, folder.startAccessingSecurityScopedResource()
      else { continue }
      projectFolders[version] = folder
    }
  }

  private func beginService() {
    restoreProjectFolders()
    launch()
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
      guard let self, self.origin == nil, !self.quitPending else { return }
      self.failed(
        "Agent Space couldn’t open its local inbox. Check that the profile drive is available and no other copy is using it, then reopen Agent Space."
      )
    }
  }

  private func buildMenus() {
    let main = NSMenu()
    func menu(_ title: String) -> NSMenu {
      let m = NSMenu(title: title)
      let entry = NSMenuItem()
      entry.submenu = m
      main.addItem(entry)
      return m
    }
    let app = menu("Agent Space")
    app.addItem(
      withTitle: "About Agent Space",
      action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    app.addItem(.separator())
    if let login {
      loginMenu = addLoginOption(app, login)
      app.addItem(.separator())
    }
    app.addItem(
      withTitle: "Hide Agent Space", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"
    )
    app.addItem(
      withTitle: "Quit Agent Space", action: #selector(NSApplication.terminate(_:)),
      keyEquivalent: "q")
    let file = menu("File")
    file.addItem(withTitle: "New Message", action: #selector(compose), keyEquivalent: "k").target =
      self
    file.addItem(
      withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
    let edit = menu("Edit")
    for (label, selector, key) in [
      ("Undo", "undo:", "z"), ("Redo", "redo:", "Z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"),
      ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a"),
    ] {
      edit.addItem(withTitle: label, action: NSSelectorFromString(selector), keyEquivalent: key)
    }
    let win = menu("Window")
    win.addItem(withTitle: "Show Inbox", action: #selector(show), keyEquivalent: "1").target = self
    win.addItem(withTitle: "Toggle Compact Window", action: #selector(compact), keyEquivalent: "M")
      .target = self
    win.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    NSApp.windowsMenu = win
    NSApp.mainMenu = main
    let icon = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item = icon
    icon.button?.image = NSImage(
      systemSymbolName: "bubble.left.and.bubble.right", accessibilityDescription: "Agent Space")
    icon.button?.imagePosition = .imageLeading
    setStatus(testMode ? "Practice" : connectionTitle)
    icon.button?.target = self
    icon.button?.action = #selector(menuClick)
    icon.button?.sendAction(on: [.leftMouseDown, .rightMouseDown])
  }

  @objc private func menuClick() {
    if NSApp.currentEvent?.type == .rightMouseDown, let item {
      let menu = NSMenu()
      menu.addItem(withTitle: connectionTitle, action: nil, keyEquivalent: "")
      menu.addItem(.separator())
      menu.addItem(withTitle: "Show Inbox", action: #selector(show), keyEquivalent: "").target =
        self
      menu.addItem(withTitle: "New Message", action: #selector(compose), keyEquivalent: "").target =
        self
      menu.addItem(
        withTitle: "Toggle Compact Window", action: #selector(compact), keyEquivalent: ""
      ).target = self
      menu.addItem(.separator())
      if let login {
        _ = addLoginOption(menu, login)
        menu.addItem(.separator())
      }
      menu.addItem(
        withTitle: "Quit Agent Space", action: #selector(NSApplication.terminate(_:)),
        keyEquivalent: "q"
      ).target = NSApp
      item.menu = menu
      item.button?.performClick(nil)
      item.menu = nil
    } else if window.isKeyWindow && window.isVisible {
      window.performClose(nil)
    } else {
      show()
    }
  }

  @objc private func compact() {
    show()
    if window.frame.width > 720 {
      largeFrame = window.frame
      let screen = window.screen?.visibleFrame ?? NSScreen.main!.visibleFrame
      let height = min(720, screen.height - 24)
      window.setFrame(
        NSRect(x: screen.maxX - 506, y: screen.maxY - height - 12, width: 494, height: height),
        display: true, animate: !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    } else {
      if let f = largeFrame {
        window.setFrame(
          f, display: true, animate: !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
      } else {
        window.setContentSize(NSSize(width: 1160, height: 760))
        window.center()
      }
    }
  }

  private func setStatus(_ title: String) {
    connectionTitle = title
    item?.button?.toolTip = "Agent Space · " + title
  }

  private func updateBadge(_ count: Int) {
    guard count != badgeCount else { return }
    badgeCount = count
    badgeUpdate?.cancel()
    let update = DispatchWorkItem { [weak self] in
      guard let self, count == self.badgeCount else { return }
      let display = count > 99 ? "99+" : String(count)
      self.item?.button?.title = count > 0 ? " " + display : ""
      NSApp.dockTile.badgeLabel = count > 0 ? display : nil
    }
    badgeUpdate = update
    // Preapproved work can briefly enter the waiting state. Keep it silent.
    if count > 0 {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.85, execute: update)
    } else {
      update.perform()
    }
  }

  private func addLoginOption(_ menu: NSMenu, _ login: LoginItem) -> NSMenuItem {
    let option = menu.addItem(
      withTitle: "Open at Login", action: #selector(toggleLogin(_:)),
      keyEquivalent: "")
    option.target = self
    updateOption(option, login.state)
    return option
  }

  private func updateOption(_ option: NSMenuItem, _ state: LoginItem.State) {
    let settings = state == .approval || state == .unavailable
    option.title = settings ? "Open Login Items…" : "Open at Login"
    option.state = state == .on ? .on : .off
    option.representedObject = state.rawValue
  }

  @objc private func toggleLogin(_ sender: NSMenuItem) {
    guard let login else { return }
    let state = login.state
    // Do not invert a choice that just changed in System Settings.
    guard state.rawValue == sender.representedObject as? String else {
      syncLogin()
      return
    }
    if state == .approval || state == .unavailable {
      SMAppService.openSystemSettingsLoginItems()
      return
    }
    setLogin(state == .off)
  }

  private func setLogin(_ enabled: Bool) {
    guard let login else { return }
    login.setEnabled(enabled)
    syncLogin()
    if login.failed || login.state == .approval {
      let alert = NSAlert()
      alert.messageText =
        login.failed ? "Couldn’t change Open at Login" : "Allow Agent Space at login"
      alert.informativeText =
        "Check Agent Space in System Settings → General → Login Items & Extensions."
      alert.addButton(withTitle: "Open Login Items")
      alert.addButton(withTitle: "Later")
      if alert.runModal() == .alertFirstButtonReturn { SMAppService.openSystemSettingsLoginItems() }
    }
  }

  private func syncLogin() {
    guard let login else { return }
    if let loginMenu { updateOption(loginMenu, login.state) }
    if ready { tell(login.snapshot()) }
  }

  @objc private func show() {
    guard capture == nil, window != nil else { return }
    if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    if let message = hiddenFailure {
      hiddenFailure = nil
      failed(message)
      return
    }
    if let path = deferredWorkFolder {
      deferredWorkFolder = nil
      selectWorkFolder(path)
    }
    loadInbox()
  }

  @objc private func compose() {
    show()
    tell(["op": "compose"])
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    show()
    return true
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  private func setup(_ p: Process, _ arguments: [String]) {
    let node = directory.appendingPathComponent("node")
    let home = files.homeDirectoryForCurrentUser.path
    let inherited = ProcessInfo.processInfo.environment
    var env: [String: String] = [
      "HOME": home, "AGENT_SPACE_NATIVE": "1",
      "PATH":
        "\(home)/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    ]
    for key in [
      "USER", "LANG", "TMPDIR", "AGENT_SPACE_CODEX_BIN", "AGENT_SPACE_CODEX_HOME",
      "AGENT_SPACE_HOME",
      "AGENT_SPACE_MODEL", "AGENT_SPACE_EFFORT", "AGENT_SPACE_RELAY", "CODEX_HOME",
      "AGENT_SPACE_START_DIR",
    ] {
      if let value = inherited[key] { env[key] = value }
    }
    // Read the running bundle, even if another copy is installed elsewhere.
    // Never inherit these fields or send them to the relay.
    if arguments == ["start", "--native"],
      Bundle.main.bundleIdentifier == "org.agentspace.selfhosted",
      let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString")
        as? String,
      let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    {
      env["AGENT_SPACE_MAC_VERSION"] = version
      env["AGENT_SPACE_MAC_BUILD"] = build
    }
    if personalConfig {
      env["AGENT_SPACE_HOST_POLICY"] = "1"
      if let path = Bundle.main.object(forInfoDictionaryKey: "FriendsStartDir") as? String {
        env["AGENT_SPACE_START_DIR"] = path
      }
      if let temp = Bundle.main.object(forInfoDictionaryKey: "FriendsBuildTemp") as? String {
        env["TMPDIR"] = temp
      }
    }
    p.executableURL = node
    p.environment = env
    p.currentDirectoryURL = directory
    p.arguments =
      ["--disable-warning=ExperimentalWarning", directory.appendingPathComponent("cli.cjs").path]
      + arguments
    p.standardError = FileHandle.nullDevice
  }

  private func launch() {
    setup(service, [testMode ? "demo" : "start", "--native"])
    service.standardOutput = output
    service.standardInput = input
    service.terminationHandler = { [weak self] _ in
      DispatchQueue.main.async {
        guard let self else { return }
        if self.quitPending {
          NSApp.reply(toApplicationShouldTerminate: true)
        } else {
          self.failed(
            "The inbox stopped. If a second copy of Agent Space is already running, open that window instead."
          )
        }
      }
    }
    do { try service.run() } catch {
      failed("Couldn’t launch the bundled runtime.")
      return
    }
    let handle = output.fileHandleForReading
    DispatchQueue.global(qos: .userInitiated).async {
      // The service can wake the native shell even while a hidden WebView is suspended.
      var buffer = Data()
      var launched = false
      while true {
        let chunk = handle.availableData
        if chunk.isEmpty { return }
        buffer.append(chunk)
        while let end = buffer.firstIndex(of: 10) {
          let line = buffer[..<end]
          buffer.removeSubrange(...end)
          if !launched {
            guard let parsed = try? JSONSerialization.jsonObject(with: line) as? [String: String],
              let origin = parsed["origin"], let secret = parsed["session"],
              origin.range(of: #"^http://127\.0\.0\.1:\d{1,5}$"#, options: .regularExpression)
                != nil,
              secret.range(of: #"^[a-zA-Z0-9_-]{43}$"#, options: .regularExpression) != nil
            else { return }
            launched = true
            DispatchQueue.main.async { self.open(origin, secret) }
          } else if let frame = try? JSONDecoder().decode(Availability.self, from: line) {
            DispatchQueue.main.async {
              guard self.hiddenFailure == nil, !self.showingFailure else { return }
              self.setStatus(frame.status.title)
              self.updateBadge(frame.badge)
            }
          } else if let frame = try? JSONDecoder().decode(ApprovalFrame.self, from: line) {
            DispatchQueue.main.async { self.approvals?.receive(frame) }
          }
        }
      }
    }
  }

  private func open(_ origin: String, _ secret: String) {
    guard !quitPending, !showingFailure else { return }
    self.origin = origin
    if !testMode {
      try? input.fileHandleForWriting.write(
        contentsOf: Data("watch-approvals\nwatch-availability\n".utf8))
      recovery = ConnectionRecovery { [weak self] in
        guard let self, self.service.isRunning, !self.quitPending else { return }
        try? self.input.fileHandleForWriting.write(contentsOf: Data("resume-connection\n".utf8))
      }
    }
    // Login only needs the receiver. Avoid starting WebKit or focusing an
    // inbox until the owner asks for it, including via a notification.
    inboxToken = secret
    if window.isVisible || capture != nil { loadInbox() }
  }

  private func loadInbox() {
    guard let origin, let secret = inboxToken, web == nil else { return }
    inboxToken = nil
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    let scripts = config.userContentController
    scripts.add(self, name: "friends")
    if login != nil {
      // The page may read status. The write channel only exists in WebKit's
      // isolated client world and requires a real click in the active inbox.
      scripts.add(self, contentWorld: .defaultClient, name: "loginChoice")
      scripts.addUserScript(
        WKUserScript(
          source: """
            document.addEventListener('click', event => {
              if (!event.isTrusted || !(event.target instanceof Element)) return;
              const op = event.target.closest('button[data-login-choice]')?.dataset.loginChoice;
              if (op) window.webkit.messageHandlers.loginChoice.postMessage({op});
            }, true);
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
    }
    let source =
      "if (location.origin === '\(origin)') sessionStorage.setItem('friends','\(secret)')"
    scripts.addUserScript(
      WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let view = WKWebView(frame: window.contentView!.bounds, configuration: config)
    view.underPageBackgroundColor = window.backgroundColor
    view.navigationDelegate = self
    view.allowsBackForwardNavigationGestures = false
    window.contentView = view
    web = view
    view.load(URLRequest(url: URL(string: origin + "/")!))
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
      guard let self, !self.ready, !self.quitPending else { return }
      self.failed("Agent Space couldn’t load its local inbox. Reopen Agent Space and try again.")
    }
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let origin, action.request.url?.absoluteString == origin + "/",
      action.targetFrame?.isMainFrame == true
    else {
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    ready = false
    webView.reload()
  }

  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls where url.scheme == "agentspace" && url.absoluteString.count <= 1600 {
      if url.host == "invite", url.absoluteString.hasPrefix("agentspace://invite#") {
        tell(["op": "invite", "link": url.absoluteString])
      } else if url.host == "lane", let id = UUID(uuidString: url.lastPathComponent) {
        tell(["op": "lane", "id": id.uuidString.lowercased()])
      }
    }
    show()
  }

  private func tell(_ message: [String: String]) {
    guard ready, let web else {
      pending.append(message)
      return
    }
    web.callAsyncJavaScript(
      "window.dispatchEvent(new CustomEvent('friends',{detail:message}));",
      arguments: ["message": message], in: nil, in: .page, completionHandler: nil)
  }

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let origin,
      message.frameInfo.request.url?.absoluteString == origin + "/",
      let detail = message.body as? [String: Any], let op = detail["op"] as? String
    else { return }
    switch op {
    case "loginState":
      syncLogin()
    case "enableLogin", "disableLogin", "dismissLogin", "openLoginItems":
      guard message.name == "loginChoice", message.world == .defaultClient,
        let login, window.isKeyWindow, NSApp.isActive, message.webView === web
      else { return }
      if op == "dismissLogin" {
        login.dismiss()
        syncLogin()
      } else if op == "openLoginItems" {
        SMAppService.openSystemSettingsLoginItems()
      } else {
        setLogin(op == "enableLogin")
      }
    case "openNotificationSettings":
      guard !testMode, let bundle = Bundle.main.bundleIdentifier,
        let settings = URL(
          string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id="
            + bundle
        )
      else { return }
      // Only a locally chosen, fixed destination. Never open a URL from an alert.
      NSWorkspace.shared.open(settings)
    case "notificationSettings":
      approvals?.checkSettings { [weak self] blocked in
        self?.tell(["op": "notificationSettings", "blocked": blocked ? "true" : "false"])
      }
    case "badge":
      if testMode { updateBadge(max(0, detail["count"] as? Int ?? 0)) }
    case "ready":
      if !ready {
        ready = true
        for m in pending { tell(m) }
        pending.removeAll()
        syncLogin()
      }
      if let capture, testMode, (detail["demo"] as? Bool) == true && !didCapture {
        didCapture = true
        if CommandLine.arguments[1] != "--render-practice" {
          let scenes = [
            "--render-handoff": "showPracticeHandoff", "--render-group": "showPracticeGroup",
          ]
          tell(["op": scenes[CommandLine.arguments[1]] ?? "showPracticeAccess"])
          DispatchQueue.main.asyncAfter(deadline: .now() + 16) { [weak self] in
            if let self, self.didCapture { self.failed("Practice preview did not open.") }
          }
        } else {
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { self.snapshot(to: capture) }
        }
      }
    case "accessVisible", "handoffVisible", "groupVisible":
      if let capture, didCapture,
        ["--render-access", "--render-handoff", "--render-group"].contains(CommandLine.arguments[1])
      {
        didCapture = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.25) { self.snapshot(to: capture) }
      }
    case "compact":
      compact()
    case "copy":
      if let value = detail["value"] as? String,
        InviteClipboard.accepts(value)
          || value.range(of: #"^codex/friends-[a-f0-9]{8}$"#, options: .regularExpression) != nil,
        value.count <= 2200
      {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(value, forType: .string)
      }
    case "projectFolders":
      if let roots = detail["roots"] as? [String: String] { saveProjectFolders(roots) }
    case "choose":
      guard !testMode, let field = detail["field"] as? String,
        ["Read source", "Editable file", "Git folder"].contains(field)
      else { return }
      let panel = NSOpenPanel()
      panel.canChooseDirectories = field == "Git folder"
      panel.canChooseFiles = !panel.canChooseDirectories
      panel.resolvesAliases = false
      panel.allowsMultipleSelection = false
      panel.prompt = "Choose"
      panel.beginSheetModal(for: window) { result in
        if field == "Git folder" { self.pickedProject = result == .OK ? panel.url : nil }
        self.tell([
          "op": "selected", "field": field, "value": result == .OK ? (panel.url?.path ?? "") : "",
        ])
      }
    case "plugin":
      guard !testMode, plugin == nil else { return }
      let p = Process()
      plugin = p
      setup(p, ["install"])
      p.standardOutput = FileHandle.nullDevice
      p.terminationHandler = { [weak self] child in
        DispatchQueue.main.async {
          self?.tell([
            "op": "plugin",
            "value": child.terminationStatus == 0
              ? "installed"
              : "Check that the Codex CLI is available, then try again.",
          ])
          self?.plugin = nil
        }
      }
      do { try p.run() } catch {
        plugin = nil
        tell(["op": "plugin", "value": "Could not open the installer."])
      }
    default: break
    }
  }

  private func snapshot(to url: URL) {
    let settings = WKSnapshotConfiguration()
    if let web { settings.snapshotWidth = NSNumber(value: Double(web.bounds.width * 2)) }
    web?.takeSnapshot(with: settings) { image, error in
      guard let image, let raw = image.tiffRepresentation, let rep = NSBitmapImageRep(data: raw),
        let png = rep.representation(using: .png, properties: [:])
      else {
        self.failed("Snapshot failed.")
        return
      }
      do { try png.write(to: url, options: .withoutOverwriting) } catch {
        self.failed("Could not write the practice snapshot.")
        return
      }
      NSApp.terminate(nil)
    }
  }

  private func failed(_ message: String) {
    guard !quitPending, !showingFailure else { return }
    if capture == nil, window?.isVisible != true {
      guard hiddenFailure == nil else { return }
      hiddenFailure = message
      setStatus("Inbox unavailable · Open Agent Space")
      updateBadge(0)
      return
    }
    showingFailure = true
    if capture == nil {
      let alert = NSAlert()
      alert.messageText = "Agent Space"
      alert.informativeText = message
      alert.addButton(withTitle: "Quit")
      alert.runModal()
    } else {
      FileHandle.standardError.write(Data((message + "\n").utf8))
    }
    NSApp.terminate(nil)
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if let plugin, plugin.isRunning { return .terminateCancel }
    guard service.isRunning else { return .terminateNow }
    quitPending = true
    try? input.fileHandleForWriting.write(contentsOf: Data("quit\n".utf8))
    try? input.fileHandleForWriting.close()
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
      if self.service.isRunning { self.service.terminate() }
    }
    return .terminateLater
  }
}
