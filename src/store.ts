export type State = 'pending' | 'approved' | 'rejected' | 'running' | 'done' | 'failed';

export interface Entry {
  id: string;
  state: State;
  /** Identifies agent + tool + arguments, to find an open request for the same action. */
  fingerprint: string;
  expiresAt: number;
  approver?: string;
  result?: unknown;
}

/**
 * Where requests live. `move` must be atomic: with several service instances it is the only thing
 * that stops an action from running twice. In SQL: `UPDATE ... SET state = $to WHERE id = $id AND state = $from`.
 */
export interface Store {
  /** Adds the entry, or returns the open (pending or approved, not expired) one with the same fingerprint. Atomic. */
  open(entry: Entry, now: number): Promise<Entry>;
  get(id: string): Promise<Entry | undefined>;
  /** Changes the state only if it is still `from`. Returns whether it did. */
  move(id: string, from: State, to: State, patch?: Partial<Pick<Entry, 'approver' | 'result'>>): Promise<boolean>;
}

/** For one process and for tests. Entries are kept for as long as the process lives. */
export class MemoryStore implements Store {
  readonly #entries = new Map<string, Entry>();

  async open(entry: Entry, now: number): Promise<Entry> {
    for (const old of this.#entries.values()) {
      const isOpen = (old.state === 'pending' || old.state === 'approved') && old.expiresAt > now;
      if (isOpen && old.fingerprint === entry.fingerprint) return { ...old };
    }
    this.#entries.set(entry.id, { ...entry });
    return { ...entry };
  }

  async get(id: string): Promise<Entry | undefined> {
    const entry = this.#entries.get(id);
    return entry && { ...entry };
  }

  async move(id: string, from: State, to: State, patch: Partial<Pick<Entry, 'approver' | 'result'>> = {}): Promise<boolean> {
    const entry = this.#entries.get(id);
    if (entry?.state !== from) return false;
    Object.assign(entry, patch, { state: to });
    return true;
  }
}
