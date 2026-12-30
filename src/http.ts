import { makePrompt, joinPrompt, copyActivePrompt } from './invite.ts';
import { sameProject } from './project-name.ts';
import { createServer, type ServerResponse, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { token } from './identity.ts';
import { assert } from './protocol.ts';
import { action, type Companion } from './companion.ts';
import { checkRelay } from './relay-check.ts';
import { practice } from './practice.ts';
import { receiverStatus } from './receiver-status.ts';
import { safeError } from './agent-api.ts';
import { RunFailure } from './run-failure.ts';

const content: { [key: string]: [string, string] } = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/app.css': ['app.css', 'text/css; charset=utf-8'],
  '/inter.woff2': ['inter.woff2', 'font/woff2'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
function reply(res: ServerResponse, status: number, value: any) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage) {
  let raw = '';
  req.setEncoding('utf8');
  for await (const part of req) {
    raw += part;
    assert(raw.length <= 85000, 'The message is too long.');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw Error('Invalid request.');
  }
}
function same(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
type Options = {
  port: number;
  assets: string;
  login?: () => Promise<boolean>;
  standaloneDemo?: boolean;
  native?: boolean;
  practiceMode?: (active: boolean) => void;
  localInstructions?: () => boolean;
  isolate?: (signal: AbortSignal) => Promise<void>;
  plugin?: () => Promise<import('./install.ts').PluginState>;
};
export async function interfaceServer(real: Companion, opts: Options) {
  const streams = new Set<ServerResponse>();
  let linking: AbortController | undefined;
  let checking: Promise<{ signedIn: boolean; plugin: string }> | undefined;
  // One transient review per local server, rotated whenever the receiving
  // sign-in changes. No account ID is ever sent to a web view or a peer.
  let reviewed: { identity: string; nonce: string; hint?: string } | undefined;
  function connection() {
    return (checking ??= Promise.all([
      receiverStatus(real, (identity, hint) => {
        const nonce = reviewed?.identity === identity ? reviewed.nonce : token();
        reviewed = { identity, nonce, hint };
      }),
      opts.plugin?.() ?? Promise.resolve('unavailable'),
    ])
      .then(([receiver, plugin]) => ({
        ...receiver,
        ...(receiver.signedIn && reviewed && { review: reviewed.nonce, hint: reviewed.hint }),
        plugin,
        separate: !!real.executor.runner.separate,
        personal: !!opts.localInstructions?.(),
      }))
      .finally(() => {
        checking = undefined;
      }));
  }
  let sim: Awaited<ReturnType<typeof practice>> | undefined,
    transition = false,
    loginBusy = false;
  const session = token(),
    current = () => sim?.app ?? real;
  const changed = () => {
    for (const s of streams) {
      if (s.writableLength > 50000) s.destroy();
      else s.write('change\n');
    }
  };
  real.events.on('changed', changed);
  let origin = '';
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; object-src 'none'",
    );
    try {
      const path = req.url ?? '';
      if (
        'http://' + req.headers.host !== origin ||
        (req.headers.origin && req.headers.origin !== origin) ||
        req.headers['sec-fetch-site'] === 'cross-site'
      ) {
        return reply(res, 403, { error: 'Only the local companion can open this resource.' });
      }
      if (req.method === 'GET' && Object.hasOwn(content, path)) {
        const [file, type] = content[path];
        const bytes = readFileSync(join(opts.assets, file));
        res.writeHead(200, { 'Content-Type': type });
        res.end(bytes);
        return;
      }
      if (req.method === 'GET' && path === '/health') return reply(res, 200, { ok: true });
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers['x-friends'] !== '1'
      )
        return reply(res, 403, { error: 'Open the local companion.' });
      if (path === '/login' && !opts.native) {
        if (opts.standaloneDemo) return reply(res, 200, { session });
        if (!opts.login || loginBusy)
          return reply(res, 409, { error: 'Check the terminal and try again.' });
        loginBusy = true;
        try {
          if (await opts.login()) return reply(res, 200, { session });
        } finally {
          loginBusy = false;
        }
      }
      if (!same(req.headers.authorization ?? '', 'Bearer ' + session))
        return reply(res, 401, { error: 'Open a new session from the companion.' });
      if (path === '/stream') {
        if (streams.size >= 12) return reply(res, 429, { error: 'Too many open windows.' });
        res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Accel-Buffering': 'no' });
        streams.add(res);
        res.write('change\n');
        res.once('close', () => streams.delete(res));
        return;
      }
      const app = current();
      if (path === '/view')
        return reply(res, 200, { ...app.view(), standalone: !!opts.standaloneDemo, native: !!opts.native });
      if (path === '/connection') {
        assert(!app.demo && app.data.initialized, 'Finish setup to connect Codex.');
        return reply(res, 200, await connection());
      }
      if (path === '/isolate') {
        const raw = await body(req);
        assert(
          !linking &&
            !transition &&
            !opts.standaloneDemo &&
            app === real &&
            !app.demo &&
            app.data.initialized &&
            raw.device === app.data.me &&
            opts.isolate,
          'Open your own profile to connect Codex.',
        );
        const controller = (linking = new AbortController());
        res.once('close', () => controller.abort());
        try {
          await opts.isolate(controller.signal);
          return reply(res, 200, {});
        } finally {
          linking = undefined;
        }
      }
      if (path === '/practice' && !opts.standaloneDemo) {
        assert(!transition, 'Practice is still loading.');
        transition = true;
        opts.practiceMode?.(true);
        try {
          if (sim) {
            const prior = sim;
            sim = undefined;
            await prior.close();
          } else {
            sim = await practice();
            sim.app.events.on('changed', changed);
          }
          changed();
          return reply(res, 200, {});
        } finally {
          transition = false;
          opts.practiceMode?.(!!sim);
        }
      }
      if (path === '/act') {
        const raw = await body(req);
        assert(
          !transition && raw.device === app.data.me && app === current(),
          'This device changed. Please try again.',
        );
        if (raw.action.op === 'approve') {
          const t = app.data.lanes[raw.action.lane]?.tasks[raw.action.task];
          const binding =
            Object.values(app.data.projects).find((p) => sameProject(p.name, t?.request.project))
              ?.version ?? '';
          assert(raw.binding === binding, 'The selected project changed. Review the files again.');
        }
        if (app.demo)
          assert(
            ![
              'claim',
              'joinPrompt',
              'makePrompt',
              'copyActivePrompt',
              'invite',
              'project',
              'removeProject',
              'pair',
              'withdraw',
            ].includes(raw.action.op),
            'Practice uses only sample files and friends.',
          );
        if (raw.action.op === 'makePrompt')
          return reply(res, 200, await makePrompt(app, { submission: raw.action.submission }));
        if (raw.action.op === 'copyActivePrompt')
          return reply(res, 200, await copyActivePrompt(app, raw.action.id));
        if (raw.action.op === 'joinPrompt')
          return reply(res, 200, await joinPrompt(app, { invite: raw.action.invite }));
        const stillCurrent = (identity?: string) => {
          if (transition || app !== current() || res.destroyed) return false;
          if (!app.demo && (raw.action.accountFor || (raw.action.op === 'full' && raw.action.direct)))
            assert(
              identity && reviewed?.identity === identity && raw.review === reviewed.nonce,
              'Your Codex account changed. Check the sign-in and try again.',
            );
          return true;
        };
        // Check an initial, owner-entered server before saving it. A transient
        // outage must never prevent an existing user changing local settings.
        if (!app.demo && !app.data.initialized && raw.action.op === 'setup') {
          const settings = action.parse(raw.action);
          assert(settings.op === 'setup', 'Check the setup details.');
          await checkRelay(settings.relay);
          assert(stillCurrent() && !app.data.initialized, 'Setup changed. Reopen the app.');
        }
        if (raw.action.op === 'allowAgent')
          return reply(res, 200, await app.allowAgent(raw.action, stillCurrent));
        if (raw.action.op === 'full') {
          assert(
            raw.action.direct === true || app.demo || !opts.localInstructions?.(),
            'Set up a separate Codex profile before enabling full access.',
          );
          return reply(res, 200, await app.allowFull(raw.action, stillCurrent));
        }
        return reply(res, 200, app.act(raw.action));
      }
      reply(res, 404, { error: 'Unknown operation.' });
    } catch (e) {
      if (!res.headersSent)
        reply(res, 400, {
          error: e instanceof RunFailure ? new RunFailure(e.reason).message : safeError(e),
        });
      else res.destroy();
    }
  });
  server.maxConnections = 48;
  server.requestTimeout = 30000;
  server.listen(opts.port, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  return {
    origin,
    session,
    async close() {
      linking?.abort();
      real.events.off('changed', changed);
      for (const s of streams) s.end();
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
      await sim?.close();
    },
  };
}
