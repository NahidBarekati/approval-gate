import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { canonical } from './canonical.ts';
import { MemoryStore, type Entry, type Store } from './store.ts';

export { canonical } from './canonical.ts';
export { PostgresStore, SCHEMA, type Queryable } from './postgres-store.ts';
export { MemoryStore, type Entry, type State, type Store } from './store.ts';

/** A tool call an agent wants to make. */
export interface Action {
  agent: string;
  tool: string;
  args: unknown;
}

export type Refusal =
  | 'bad-ticket' | 'expired' | 'changed' | 'self-approval' | 'unknown'
  | 'pending' | 'rejected' | 'running' | 'already-decided' | 'failed';

export class Refused extends Error {
  readonly reason: Refusal;
  constructor(reason: Refusal) {
    super(`Refused: ${reason}`);
    this.name = 'Refused';
    this.reason = reason;
  }
}

export interface Options {
  /** At least 32 bytes, kept on the server. The agent never sees it. */
  secret: string;
  /** How long a request can be approved and executed. Default: 10 minutes. */
  ttlMs?: number;
  store?: Store;
  now?: () => number;
}

interface Claims {
  id: string;
  fingerprint: string;
  expiresAt: number;
}

export function createGate({ secret, ttlMs = 10 * 60_000, store = new MemoryStore(), now = Date.now }: Options) {
  if (Buffer.byteLength(secret) < 32) throw new Error('The secret must be at least 32 bytes.');

  const sign = (body: string) => createHmac('sha256', secret).update(body).digest('base64url');
  const fingerprintOf = ({ agent, tool, args }: Action) =>
    createHash('sha256').update(canonical([agent, tool, args])).digest('base64url');

  const ticketFor = ({ id, fingerprint, expiresAt }: Claims) => {
    const body = Buffer.from(JSON.stringify({ id, fingerprint, expiresAt })).toString('base64url');
    return `${body}.${sign(body)}`;
  };

  /** The signed claims of a ticket. The signature is checked before anything is read. */
  function read(ticket: string): Claims {
    const [body, signature, ...rest] = ticket.split('.');
    if (!body || !signature || rest.length) throw new Refused('bad-ticket');
    const given = Buffer.from(signature);
    const expected = Buffer.from(sign(body));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Refused('bad-ticket');
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as Claims;
    if (claims.expiresAt <= now()) throw new Refused('expired');
    return claims;
  }

  async function entryOf(id: string): Promise<Entry> {
    const entry = await store.get(id);
    if (!entry) throw new Refused('unknown');
    return entry;
  }

  async function decide(ticket: string, approver: string, action: Action, to: 'approved' | 'rejected') {
    const claims = read(ticket);
    // The approver is shown the action; it has to be the one in the ticket.
    if (fingerprintOf(action) !== claims.fingerprint) throw new Refused('changed');
    // An empty name is a missing login, not a person.
    if (!approver.trim() || approver.trim().toLowerCase() === action.agent.trim().toLowerCase()) throw new Refused('self-approval');
    if (!(await store.move(claims.id, 'pending', to, { approver }))) {
      await entryOf(claims.id);
      throw new Refused('already-decided');
    }
  }

  return {
    /** Called by the agent's side. The same open action gets the same request, not a second approval card. */
    async request(action: Action): Promise<{ id: string; ticket: string }> {
      const fingerprint = fingerprintOf(action);
      const fresh: Entry = { id: randomUUID(), state: 'pending', fingerprint, expiresAt: now() + ttlMs };
      const entry = await store.open(fresh, now());
      return { id: entry.id, ticket: ticketFor(entry) };
    },

    /** Called only from a route where a person is signed in. Never expose it to the agent. */
    approve: (ticket: string, approver: string, action: Action) => decide(ticket, approver, action, 'approved'),
    reject: (ticket: string, approver: string, action: Action) => decide(ticket, approver, action, 'rejected'),

    /**
     * Runs `run` if this exact action was approved. It runs at most once: a repeat gets the first result.
     * If `run` throws, nobody knows whether the side effect happened, so it is not tried again.
     */
    async execute<T>(ticket: string, action: Action, run: (idempotencyKey: string) => Promise<T>): Promise<T> {
      const claims = read(ticket);
      if (fingerprintOf(action) !== claims.fingerprint) throw new Refused('changed');

      if (!(await store.move(claims.id, 'approved', 'running'))) {
        const entry = await entryOf(claims.id);
        if (entry.state === 'done') return entry.result as T;
        throw new Refused(entry.state === 'approved' ? 'running' : entry.state);
      }

      let result: T;
      try {
        result = await run(claims.id);
      } catch (error) {
        await store.move(claims.id, 'running', 'failed');
        throw error;
      }
      await store.move(claims.id, 'running', 'done', { result });
      return result;
    },
  };
}
