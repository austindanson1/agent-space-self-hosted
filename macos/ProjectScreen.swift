// A fixed, disposable iOS Simulator host. Project input is a web document,
// never Swift source, entitlements, compiler options or a native app bundle.
import UIKit
import WebKit

@main
final class App: UIResponder, UIApplicationDelegate {
  func application(_ app: UIApplication, configurationForConnecting session: UISceneSession,
                   options: UIScene.ConnectionOptions) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: nil, sessionRole: session.role)
    config.delegateClass = Scene.self
    return config
  }
}

final class Scene: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    guard let scene = scene as? UIWindowScene else { return }
    let host = UIWindow(windowScene: scene)
    let screen = Screen()
    host.rootViewController = screen
    host.makeKeyAndVisible()
    window = host
    screen.start()
  }
}

private let origin = URL(string: "friends-screen://local/index.html")!
private let csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

// Only the initial, in-memory document can be requested. There is no
// localhost server, file: access, page message bridge or persistent store.
final class Document: NSObject, WKURLSchemeHandler {
  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard task.request.url == origin, task.request.httpMethod == "GET",
          let path = Bundle.main.url(forResource: "document", withExtension: "html"),
          let body = try? Data(contentsOf: path),
          let response = HTTPURLResponse(url: origin, statusCode: 200, httpVersion: nil, headerFields: [
            "Content-Type":"text/html; charset=utf-8", "Content-Security-Policy":csp,
            "Referrer-Policy":"no-referrer", "X-DNS-Prefetch-Control":"off"
          ])
    else { task.didFailWithError(URLError(.resourceUnavailable)); return }
    task.didReceive(response)
    task.didReceive(body)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Screen: UIViewController, WKNavigationDelegate, WKUIDelegate {
  var web: WKWebView!
  var started = false
  var finished = false
  var checks = [[String:String]]()

  func start() {
    guard let file = Bundle.main.url(forResource:"checks",withExtension:"json"),
      let data = try? Data(contentsOf:file),
      let steps = try? JSONDecoder().decode([[String:String]].self,from:data),
      !steps.isEmpty else { done(0,"input"); return }
    checks = steps
    let setup = WKWebViewConfiguration()
    setup.websiteDataStore = .nonPersistent()
    setup.setURLSchemeHandler(Document(), forURLScheme: "friends-screen")
    setup.preferences.javaScriptCanOpenWindowsAutomatically = false
    let controller = setup.userContentController
    controller.addUserScript(WKUserScript(source: """
      for (const k of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport','open','Worker','SharedWorker']) {
        try { Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false}); } catch {}
      }
      """, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "deny-external",
      encodedContentRuleList: #"[{"trigger":{"url-filter":"^([a-z]+:)?//"},"action":{"type":"block"}},{"trigger":{"url-filter":"^friends-screen://local/index\\.html$"},"action":{"type":"ignore-previous-rules"}}]"#
    ) { [weak self] list, error in
      guard let self = self else { return }
      guard let list = list, error == nil else { self.done(0,"rules"); return }
      controller.add(list)
      let web = WKWebView(frame:self.view.bounds,configuration:setup)
      self.web = web
      web.navigationDelegate = self
      web.uiDelegate = self
      web.autoresizingMask = [.flexibleWidth,.flexibleHeight]
      self.view.addSubview(web)
      web.load(URLRequest(url:origin))
    }
    DispatchQueue.main.asyncAfter(deadline:.now()+60) { self.done(0,"timeout") }
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler(!started && action.targetFrame?.isMainFrame == true && action.request.url == origin ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
               initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
               decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    done(0,"navigation")
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { done(0,"stopped") }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard !started else { return }
    started = true
    check(0,0)
  }

  // Run assertions in a separate JS world. Pass selectors and values as data.
  // No script from the requester is evaluated as an assertion.
  func check(_ index:Int, _ attempt:Int) {
    if finished { return }
    if index == checks.count { done(index,"passed"); return }
    let run = """
      let el;
      try { el = document.querySelector(step.selector); } catch { return 'selector'; }
      if (step.op === 'absent') return !el ? 'ok' : 'present';
      if (!el) return 'missing';
      let rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      if (!rect.width || !rect.height || style.visibility === 'hidden' ||
          style.display === 'none' || Number(style.opacity) === 0) return 'hidden';
      switch (step.op) {
        case 'visible': return 'ok';
        case 'text': return el.innerText?.includes(step.value) ? 'ok' : 'text';
        case 'value': return el.value === step.value ? 'ok' : 'value';
        case 'tap':
          if (el.disabled || style.pointerEvents === 'none') return 'disabled';
          el.click(); return 'ok';
        case 'type':
          if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) ||
              el.disabled || el.readOnly || !['text','search','textarea'].includes(el.type)) return 'input';
          el.value = step.value;
          el.dispatchEvent(new Event('input',{bubbles:true}));
          el.dispatchEvent(new Event('change',{bubbles:true}));
          return 'ok';
        default: return 'unknown';
      }
      """
    web.callAsyncJavaScript(run, arguments:["step":checks[index]], in:nil, in:.defaultClient) {
      [weak self] result in
      guard let self = self else {return}
      guard case .success(let raw) = result, let status = raw as? String else {
        self.done(index,"renderer");return
      }
      if status == "ok" {
        DispatchQueue.main.asyncAfter(deadline:.now()+0.1){self.check(index+1,0)}
      } else if attempt < 26 && !["selector","unknown","input"].contains(status) {
        DispatchQueue.main.asyncAfter(deadline:.now()+0.12){self.check(index,attempt+1)}
      } else { self.done(index,status) }
    }
  }
  func done(_ count:Int, _ status:String) {
    if finished {return}
    finished = true
    // Send only an enumerated status and count. Never return the DOM or page logs.
    print("AGENT_SPACE_SCREEN_<NONCE> \(count) \(status)")
    fflush(stdout)
    DispatchQueue.main.asyncAfter(deadline:.now()+0.15){exit(0)}
  }
}
