type Destination = 'complete' | 'blocked' | 'requester' | 'owner_action' | 'owner_reply';
type Parties = { ownerName?: string; sender: string; group?: { audience: string[] } };

// Keep the actual result in the chat. Machine-specific status trailers duplicate
// the visible task status and may include details meant only for the owner.
export function withoutStatusFooter(text: string) {
  const i = text.lastIndexOf('\nCodex Status:');
  if (i < 1) return text;
  const trailer = text.slice(i + 1);
  if (
    !/^Codex Status: (?:COMPLETE|NEEDS INPUT|BLOCKED|FAILED)\r?\nCodex Did: [^\r\n]+\r?\nCodex Needs: [^\r\n]+\s*$/u.test(
      trailer,
    )
  )
    return text;
  return text.slice(0, i).trimEnd() || text;
}

export function routeReply(reply: { message: string; next: Destination }, parties: Parties) {
  const { next } = reply;
  const message = withoutStatusFooter(reply.message);
  // A model can sometimes select "requester" while asking its own operator.
  // Only ever narrow the audience. Never publish a locally directed question.
  if (
    (next === 'complete' || next === 'blocked' || next === 'requester') &&
    parties.ownerName &&
    (next === 'requester' || /[?？]/u.test(message))
  ) {
    const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
    const owner = norm(parties.ownerName);
    const first = owner.split(/\s+/)[0];
    const other = norm(parties.sender);
    if (owner !== other) {
      const names = [owner];
      if (first !== other.split(/\s+/)[0]) names.push(first);
      const sentences = norm(message)
        .split(/(?:[.!?]\s+|\n+)/u)
        .map((part) => part.replace(/^(?:hey |hi |hello )?@?/, ''));
      if (
        sentences.some((line) =>
          names.some((name) => name && line.startsWith(name) && /^[,，:—]/u.test(line.slice(name.length))),
        )
      )
        return { message, next: 'owner_action' as const };
    }
  }
  return { message, next };
}
