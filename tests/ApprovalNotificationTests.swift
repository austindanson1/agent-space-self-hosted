import Foundation
import UserNotifications

@main
struct ApprovalNotificationTests {
  static func main() throws {
    let original = ApprovalNotice(
      id: String(repeating: "a", count: 64), lane: UUID().uuidString, task: UUID().uuidString,
      sender: "Rowan", audience: 2, preview: "Check the release notes.")
    let other = ApprovalNotice(
      id: String(repeating: "b", count: 64), lane: original.lane, task: UUID().uuidString,
      sender: "Rowan", audience: 3, preview: "Test the update.")
    let request = original.notification
    let category = ApprovalNotice.category
    precondition(request.content.categoryIdentifier == category.identifier)
    precondition(category.actions.count == 1 && category.actions[0].title == "Allow once")
    precondition(category.actions[0].options == [.authenticationRequired])
    precondition(request.content.sound == nil && request.content.userInfo.isEmpty)
    precondition(request.content.body == original.preview)
    precondition(request.content.subtitle.contains("Private"))
    precondition(other.notification.content.subtitle.contains("group"))
    var build = original
    build.build = true
    let prompt = build.notification.content
    precondition(prompt.title == "Allow a build for Rowan?")
    precondition(prompt.subtitle.contains("work folder") && prompt.subtitle.contains("Private"))
    precondition(prompt.categoryIdentifier == category.identifier && prompt.sound == nil)
    var account = original
    account.account = true
    let changed = account.notification.content
    precondition(changed.title == "Let Rowan use this Codex account?")
    precondition(
      changed.subtitle.contains("Sign-in changed") && changed.subtitle.contains("Private"))
    precondition(changed.categoryIdentifier == category.identifier && changed.sound == nil)
    precondition(changed.userInfo.isEmpty && changed.body == original.preview)
    let allow = category.actions[0].identifier
    let id = request.identifier
    var inbox = ApprovalInbox(presented: [])
    _ = inbox.update([original])
    precondition(inbox.takeNew() == [original])
    _ = inbox.update([original, other])
    precondition(inbox.takeNew() == [other])
    precondition(inbox.respond(id, action: UNNotificationDismissActionIdentifier) == nil)
    precondition(
      inbox.respond(id, action: UNNotificationDefaultActionIdentifier) == .open(original))
    precondition(inbox.respond(id, action: "unknown") == nil)
    precondition(inbox.respond(id, action: allow) == .allow(original.id))
    precondition(inbox.respond(id, action: allow) == nil)
    precondition(inbox.failed(original.id) == .failed(original))
    precondition(inbox.takeNew().isEmpty)
    let updated = inbox.update([other])
    precondition(updated.removed == [original.id] && updated.actions.isEmpty)
    precondition(inbox.respond(id, action: allow) == nil)
    precondition(inbox.respond(other.notification.identifier, action: allow) == .allow(other.id))
    // A cold launch is not permission to act until the real profile has been loaded.
    var cold = ApprovalInbox(presented: [original.id])
    precondition(cold.respond(id, action: allow) == nil)
    precondition(cold.respond(id, action: allow) == nil)
    precondition(cold.update([original]).actions == [.allow(original.id)])
    precondition(cold.takeNew().isEmpty)
    var stale = ApprovalInbox(presented: [original.id])
    precondition(stale.respond(id, action: allow) == nil)
    precondition(stale.update([other]).actions.isEmpty)
    precondition(stale.takeNew() == [other])
    print(
      "Mac action, privacy, exact routing, duplicate, dismissal, stale and cold-launch checks passed."
    )
  }
}
