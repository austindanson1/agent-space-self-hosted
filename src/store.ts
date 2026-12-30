import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { chmodSync, existsSync, lstatSync } from 'node:fs';
import { assert, defaults } from './protocol.ts';
import { hash, identity, privateDir, pub, type Keys } from './identity.ts';
import type { Audit, State } from './model.ts';

export function audit(s: State, who: string, action: string, subject: string, note = '') {
  const prev = s.audit.at(-1);
  const rec = { n: (prev?.n ?? 0) + 1, at: Date.now(), who, action, subject, note, prev: prev?.hash ?? '' };
  s.audit.push({ ...rec, hash: hash(JSON.stringify(rec)) });
}

export function checkAudit(records: Audit[]) {
  return records.every(
    ({ hash: h, ...rest }, i) =>
      rest.n === i + 1 && rest.prev === (records[i - 1]?.hash ?? '') && hash(JSON.stringify(rest)) === h,
  );
}

export class Store {
  db: DatabaseSync;
  keys: Keys;
  data: State;
  changed: () => void = () => {};
  active = false;
  dir: string;
  constructor(dir: string, relay: string, name: string) {
    this.dir = dir;
    privateDir(dir);
    this.keys = identity(dir);
    const file = join(dir, 'friends.sqlite');
    if (existsSync(file)) {
      const st = lstatSync(file);
      assert(
        st.isFile() && st.nlink === 1 && (!process.getuid || st.uid === process.getuid()),
        'Invalid profile database.',
      );
    }
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.db.exec(
      'PRAGMA busy_timeout=1500; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY,rev INTEGER, state TEXT NOT NULL);',
    );
    const row = this.db.prepare('SELECT * FROM profile WHERE id=1').get();
    this.data = row
      ? JSON.parse(String(row.state))
      : {
          name,
          relay,
          me: pub(this.keys),
          limits: { ...defaults },
          initialized: false,
          paused: false,
          contacts: {},
          pending: {},
          invitations: {},
          lanes: {},
          projects: {},
          grants: {},
          runs: [],
          changes: {},
          audit: [],
          outbox: [],
          received: {},
          rev: 0,
        };
    assert(this.data.me === pub(this.keys), 'Device key does not match profile.');
    assert(
      checkAudit(this.data.audit),
      'Activity history is inconsistent. Restore this profile from a trusted backup.',
    );
    if (!row) this.db.prepare('INSERT INTO profile VALUES(1,0,?)').run(JSON.stringify(this.data));
  }
  // Every operation is synchronous and either commits state + outbox together or neither.
  write<T>(fn: (s: State) => T): T {
    assert(!this.active, 'Nested operation.');
    this.active = true;
    try {
      const next = structuredClone(this.data);
      const value = fn(next);
      if (value instanceof Promise)
        throw Error('Do not hold a write open across an asynchronous operation.');
      next.rev++;
      const r = this.db
        .prepare('UPDATE profile SET rev=?,state=? WHERE id=1 AND rev=?')
        .run(next.rev, JSON.stringify(next), this.data.rev);
      assert(Number(r.changes) === 1, 'Another companion opened this profile. Restart before continuing.');
      this.data = next;
      this.changed();
      return value;
    } finally {
      this.active = false;
    }
  }
  close() {
    this.db.close();
  }
}
