import { needsSharingReview } from '../src/disclosure.ts';

export function ContactCheck({ text, audience = '' }: { text: string; audience?: string }) {
  if (!needsSharingReview(text)) return null;
  return (
    <label className="check privacy-check">
      <input key={JSON.stringify([text, audience])} type="checkbox" required />I checked these details and
      can share them here.
    </label>
  );
}
