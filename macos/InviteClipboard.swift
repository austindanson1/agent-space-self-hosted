import Foundation

// Only the invite types the local companion produces may cross the clipboard bridge.
enum InviteClipboard {
  static func accepts(_ value: String) -> Bool {
    guard value.utf8.count <= 2200, !value.contains(where: \.isNewline) else { return false }
    let line =
      #"^Open Agent Space\. If missing, install it from https://github\.com/austindanson1/agent-space-self-hosted using INSTALL\.md\. Use the team relay at wss?://[a-zA-Z0-9._\[\]:-]+/ and pair me with this invite\. Leave access off\. "#
    let link = #"agentspace://invite#[\w-]{32,1500}$"#
    return value.range(of: "^" + link, options: .regularExpression) != nil
      || value.range(of: line + link, options: .regularExpression) != nil
  }
}
