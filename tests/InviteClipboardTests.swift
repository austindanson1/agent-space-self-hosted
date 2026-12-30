import Foundation

@main
struct InviteClipboardTests {
  static func main() {
    guard let line = readLine(), let link = line.split(separator: " ").last else {
      fatalError("Supply a generated invitation")
    }
    precondition(InviteClipboard.accepts(line))
    precondition(InviteClipboard.accepts(String(link)))
    precondition(!InviteClipboard.accepts(line + "\n"))
    precondition(!InviteClipboard.accepts(line + " added text"))
    precondition(
      !InviteClipboard.accepts(line.replacingOccurrences(of: "github.com", with: "example.org")))
    precondition(
      !InviteClipboard.accepts(
        line.replacingOccurrences(of: "Leave access off", with: "Allow access")))
    precondition(!InviteClipboard.accepts("agentspace://invite#bad"))
    print(
      "The native clipboard accepted the exact single-line prompt and rejected altered instructions."
    )
  }
}
