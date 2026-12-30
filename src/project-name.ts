// Project names are unique ignoring case. Match the same way everywhere,
// including the approval UI. Never guess a project from a partial name.
export function sameProject(a: string, b?: string) {
  return b !== undefined && a.toLowerCase() === b.toLowerCase();
}
