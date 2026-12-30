import UIKit

// A native in-process UI smoke test. Dispatch UIKit control events so the
// test exercises the same handlers as the user. No physical taps or login.
@MainActor func verifyCounter(_ root: UIView) {
  func find(_ id: String, _ view: UIView) -> UIView? {
    if view.accessibilityIdentifier == id { return view }
    for child in view.subviews {
      if let result = find(id, child) { return result }
    }
    return nil
  }
  func fail(_ reason: String) -> Never {
    print("POCKET_FAILED \(reason)")
    fflush(stdout)
    exit(1)
  }
  func tap(_ id: String) {
    guard let button = find(id, root) as? UIButton,
          button.isEnabled, !button.isHidden, button.window != nil,
          button.bounds.width > 0, button.bounds.height > 0 else { fail("Missing button \(id)") }
    button.sendActions(for: .touchUpInside)
  }
  func expect(_ n: Int) {
    guard let label = find("score", root) as? UILabel, label.text == String(n) else {
      fail("Expected \(n)")
    }
  }
  expect(0)
  tap("add")
  expect(1)
  tap("add")
  expect(2)
  tap("reset")
  expect(0)
  tap("reset")
  expect(0)
  tap("add")
  expect(1)
  print("POCKET_PASSED 6 native score checks")
  fflush(stdout)
  exit(0)
}
