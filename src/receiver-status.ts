import type { Companion } from './companion.ts';
import type { LocalMode } from './direct.ts';
import { hash } from './identity.ts';
import { approvedAccount } from './policy.ts';
import { RunFailure } from './run-failure.ts';

export type ReceiverStatus =
  | { signedIn: true; mode: LocalMode; workspaceAvailable?: true; check: 'connected' | 'reviewAccess' }
  | { signedIn: false; check: 'signIn' | 'profile' | 'unavailable' };

// Only the owner UI gets this projection. No fingerprint, project list,
// profile contents or friend identifiers are returned to the API.
export async function receiverStatus(
  app: Companion,
  review?: (identity: string, hint?: string) => void,
): Promise<ReceiverStatus> {
  const { direct } = app.executor.runner;
  try {
    const { identity, mode, workspaceAvailable, hint } = direct?.inspect
      ? await direct.inspect()
      : {
          identity: await (direct?.account() ?? app.executor.runner.status?.()),
          mode: 'default' as const,
          workspaceAvailable: undefined,
          hint: undefined,
        };
    if (!identity) return { signedIn: false, check: 'unavailable' };
    review?.(identity, hint);
    const { me, trust } = app.data;
    const binding = hash(me + ':' + identity);
    const stale = Object.values(trust ?? {}).some(
      (r) =>
        r.direct && !r.revoked && (!approvedAccount(r, binding) || (r.workFolder && !workspaceAvailable)),
    );
    return {
      signedIn: true,
      mode,
      ...(workspaceAvailable ? { workspaceAvailable } : {}),
      check: stale ? 'reviewAccess' : 'connected',
    };
  } catch (error) {
    const reason = error instanceof RunFailure && error.reason;
    return { signedIn: false, check: reason === 'signIn' || reason === 'profile' ? reason : 'unavailable' };
  }
}
