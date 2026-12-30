// Soft warnings are deliberately separate from blocked credential values.
// Contact data may be legitimate. It needs a human check in the owner interface.
export function needsHumanCheck(text: string) {
  const value = text.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, '');
  return (
    /(?:^|[\s"'(`=\[])(?:file:\/\/|\/(?:Users|home)\/|[a-z]:\\Users\\|~\/)[^\s]+/i.test(value) ||
    /\b(?:bank\s*(?:account|details)|routing\s*(?:number|no|#)|swift\s*code|iban|social security|private key|password|passcode|verification code|one.time (?:pass|code)|recovery (?:phrase|code)|account number)\b.{0,25}\d{3,}/i.test(
      value,
    ) ||
    /\b[\w.+-]{1,64}@[\w.-]{1,180}\.[a-z]{2,20}\b/i.test(value) ||
    /(?:^|\s)(?:\+\d{1,3}[-. ]?)?(?:\(\d{3}\)|\d{3})[-. ]\d{3}[-. ]\d{4}\b/.test(value) ||
    /\b(?:employee|customer|patient|member|passport)\s*(?:id|number|no[.]?|#)\s*[:=-]?\s*[a-z-]*\d{4,}\b/i.test(
      value,
    )
  );
}

// The owner can use external disks and build folders locally. Their paths
// must not travel to a coworker in an unattended message or attachment.
export function needsSharingReview(text: string) {
  const value = text.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, '');
  return needsHumanCheck(value) || /\/(?:Volumes|(?:private\/)?var\/folders)\/[^\s]+/i.test(value);
}

// Catch literal copies in the immediate answer. A short choice like "yes"
// or a shared project name isn't a meaningful indication of a disclosure.
// This is a backstop for an accidental quote, not a confidentiality boundary.
export function quotesPrivateAnswer(reply: string, hint?: string) {
  if (!hint) return false;
  const plain = (value: string) =>
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '');
  const candidate = plain(reply);
  return [hint, ...hint.split(/(?:[.!?。！？]\s+|\n+)/u)]
    .map(plain)
    .some((part) => part.length >= 12 && candidate.includes(part));
}
