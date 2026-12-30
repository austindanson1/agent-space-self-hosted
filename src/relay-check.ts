import { validateRelay } from './protocol.ts';

// Only check a server the owner supplied. Never follow a redirect or send
// profile, invitation, or Codex data while checking a team endpoint.
export async function checkRelay(raw: string, signal = AbortSignal.timeout(8000)) {
  const address = validateRelay(raw);
  const health = new URL('/health', address);
  health.protocol = health.protocol === 'wss:' ? 'https:' : 'http:';
  try {
    const response = await fetch(health, { redirect: 'error', credentials: 'omit', signal });
    if (!response.ok || !response.body) throw Error();
    let result = '';
    for await (const part of response.body) {
      result += new TextDecoder().decode(part);
      if (result.length > 1024) throw Error();
    }
    const data = JSON.parse(result);
    if (data?.ok === true && data.protocol === 1) return address;
  } catch {
    // Do not print the response, embedded URLs or private networking details.
  }
  throw Error('Could not verify this relay. Check the address and your connection.');
}
