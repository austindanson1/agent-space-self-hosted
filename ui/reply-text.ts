// Deliberately text only. Remote messages never create links, images or HTML.
export function inline(text: string) {
  return text.split(/(`[^`\n]{1,300}`|\*\*[^*\n]{1,300}\*\*)/g).map((part, index) => {
    if (index % 2 === 0) return { kind: 'text', text: part };
    return part.startsWith('`')
      ? { kind: 'code', text: part.slice(1, -1) }
      : { kind: 'bold', text: part.slice(2, -2) };
  });
}

type Piece = { text: string; code?: true; fold?: string };
export function parts(text: string) {
  const blocks: Piece[] = [];
  let offset = 0;
  for (const m of text.matchAll(/^```([\w+-]{0,20})[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?$/gm)) {
    const before = text.slice(offset, m.index).trim();
    if (before) blocks.push({ text: before });
    const body = m[2];
    const large = body.length > 280 || body.split('\n').length > 8;
    blocks.push({
      code: true,
      text: body,
      fold: large ? (m[1].toLowerCase() === 'json' ? 'JSON data' : 'Code block') : undefined,
    });
    offset = m.index + m[0].length;
  }
  if (!blocks.length) return [{ text }] as Piece[];
  const end = text.slice(offset).trim();
  if (end) blocks.push({ text: end });
  if (!blocks.some((b) => !b.code)) for (const block of blocks) block.fold = undefined;
  return blocks;
}

export function replyPreview(text: string) {
  const content = parts(text).find((b) => !b.code);
  return content
    ? inline(content.text)
        .map((p) => p.text)
        .join('')
    : 'Code block';
}

export function speaker(name: string, mine: boolean, message: { agent?: boolean; status?: string }) {
  if (message.status === 'failed' || message.status === 'cancelled') return 'Agent Space';
  if (!message.agent) return mine ? 'You' : name;
  return mine ? 'Your agent' : name + '’s agent';
}
