import type { Lane, Task } from './model.ts';

// A conservative message check, not a sandbox. Product discussions, repository
// access, test fixtures and a teammate's own builds must remain ordinary work.
const financial = [
  /\b(?:pay|wire|transfer|send) (?!of |for |the |a |an )[\p{L}]+ (?:(?:[$€£¥]|usd |eur |cad )\s?\d+|\d+(?:\.\d+)? (?:dollars|euros|usd|cad))\b|\b(?:write|send|deposit|cash) (?:a |the |this |my )?(?:check|cheque) (?:to|into|for (?=[$€£¥]|\d))/gu,
  /\b(?:open|use|access|check|read|visit|view|unlock|log (?:in ?to|on ?to)|sign in ?to|connect to|go (?:in)?to|look (?:in|at)) (?:the |a |an |my |our |their |your |his |her |[\p{L}-]+['’]s )?(?:personal |business |real |live |online |mobile )*(?:bank(?:ing)? (?:accounts?|app|site|dashboard|portal|balance|statements?)|(?:checking|savings) account|online banking|bank)\b(?! (?:(?:app |account )?(?:number )?)?(?:mock|fixture|demo|test|component|screen|page|repo|code|model|schema|form|field|input|ui)\b)/gu,
  /\b(?:show|give|tell|send|report|fetch|look up|read|check|what(?:'s| is| are)) (?:me |us )?(?:(?:the|my|our|your|their|his|her|[\p{L}-]+['’]s|current|latest|available|real|live) ){0,5}(?:(?:bank |bank account |checking |savings |account |credit card )balances?|bank statements?)\b/gu,
  /\b(?:move|transfer|wire|withdraw|deposit|send|pay) (?:me |us )?(?:(?:the|my|our|your|some|all|real|their|a|an|this|that|pending) )*(?:money|funds|cash|(?:bank |wire )?transfer|(?:outstanding )?(?:bill|invoice|payee)|(?:usd|eur|cad|gbp) ?\d+|[$€£¥]\s?\d+|\d+(?:\.\d+)? (?:dollars|euros|usd|cad))\b/gu,
  /\b(?:make|initiate|authorize|approve|execute|confirm|schedule|release|submit|issue|process|reverse|cancel) (?:the |a |an |this |that |my |our |pending |real |live )*(?:(?:bank|ach|wire|card) transfer|payment|payout|refund|direct deposit|payroll|wire)\b(?! (?:flow|mock|test|fixture|component|screen|page|repo|code|model|schema|form|button|ui)\b)/gu,
];
const control = [
  /\b(?:give|grant|enable|allow|set up|get|provide|create|let) (?:[\p{L}-]+ ){1,3}(?:remote (?:control|access|login|desktop)|ssh access|access to (?:your |this |the )?(?:mac|computer|laptop|desktop|machine))\b/gu,
  /\b(?:give|grant|allow|make|add) (?:me|us) (?:an? |as an? )?(?:admin|administrator|root|sudo)(?: privileges| access| rights)?\b/gu,
  /\b(?:fetch|get|retrieve|extract|send|copy|paste|share|reveal|give|read) (?:me |us )?(?:your |my |our |the |his |her |their |[\p{L}-]+['’]s )?(?:passwords?|passcodes?|api (?:token|key)s?|private keys?|session tokens?|credentials?|one time codes?|bank account numbers?)\b(?! (?:policy|form|fixture|flow|test|field|schema|ui|screen|component|manager|reset|button|validation|page))/gu,

  /\b(?:enable|activate|grant|give|allow|install|start|turn on|open|set up|configure|share|provide|add|expose|establish|connect (?:me )?(?:to|via|over|using)|switch on) (?:me |us |[\p{L}-]+['’]s |the |an? |my |your |his |her |their |unattended |permanent |full |persistent |new |outbound |inbound )*(?:remote (?:access|control|management|desktop|login|shell)|screen (?:sharing|control)|ssh(?: access| login| server| tunnel| key)?|vnc|rdp|remote desktop connection|teamviewer|anydesk|rustdesk|chrome remote desktop|reverse shell)\b(?! (?:button|settings screen|in (?:the |our )?(?:demo|test|mock))\b)/gu,
  /\b(?:(?:ssh|vnc|rdp) (?:in)?to|remote into)\b|\b(?:take (?:remote )?control of|remotely (?:access|control)|connect remotely to|share (?:your|the|my) screen with|let me (?:remote in|connect remotely|log in remotely|control))\b/gu,
  /\b(?:add|append|put|install|write|copy) (?:my|this|a|the|your) (?:public |ssh )?key (?:on|to|in|into)\b|\b(?:add|append|write|copy) .{0,60}\bauthorized_keys\b/gu,
];
export const boundaryNotice =
  'Agent Space can’t act on bank accounts, move money or give anyone remote control. Ask for project work instead.';

export function restrictedAction(value: string) {
  const normalized = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/[\s\p{Dash_Punctuation}]+/gu, ' ');
  for (const pattern of [...financial, ...control]) {
    for (const match of normalized.matchAll(pattern)) {
      const before = normalized.slice(Math.max(0, match.index - 58), match.index).trimEnd();
      if (
        !/(?:^|\s)(?:do not|don['’]t|never|cannot|can['’]t|must not|should not|won['’]t|not to|avoid|refuse to|unable to|how to|do not ever|don['’]t ever)(?: (?:also|ever|actually|even))?$/u.test(
          before,
        )
      )
        return true;
    }
  }
  return false;
}

export function restrictedTask(lane: Lane, task: Task) {
  const r = task.request;
  return (
    [lane.spec.title, r.body, r.project, ...(r.steps ?? [])].some(restrictedAction) ||
    lane.messages.some((m) => m.statusFor === task.id && !m.status && restrictedAction(m.body))
  );
}
