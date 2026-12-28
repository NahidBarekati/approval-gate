import type { Entry, State, Store } from './store.ts';

/** The one thing needed from a PostgreSQL client. `pg.Pool` fits as it is, so there is no dependency. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS approval_requests (
  id          uuid PRIMARY KEY,
  state       text NOT NULL CHECK (state IN ('pending','approved','rejected','running','done','failed')),
  fingerprint text NOT NULL,
  expires_at  bigint NOT NULL,
  approver    text,
  result      jsonb
);
-- At most one open request per action, however many instances ask at once.
CREATE UNIQUE INDEX IF NOT EXISTS approval_open ON approval_requests (fingerprint) WHERE state IN ('pending','approved');
`;

const toEntry = (row: any): Entry => ({
  id: row.id,
  state: row.state,
  fingerprint: row.fingerprint,
  expiresAt: Number(row.expires_at),
  ...(row.approver === null ? {} : { approver: row.approver }),
  ...(row.result === null ? {} : { result: row.result.value }),
});

/** For several instances of a service: every rule that must be atomic is one SQL statement. */
export class PostgresStore implements Store {
  readonly #db: Queryable;
  constructor(db: Queryable) { this.#db = db; }

  async open(entry: Entry, now: number): Promise<Entry> {
    // An expired request no longer counts as open. It stays in the table as history.
    await this.#db.query(
      `UPDATE approval_requests SET state = 'rejected' WHERE fingerprint = $1 AND state IN ('pending','approved') AND expires_at <= $2`,
      [entry.fingerprint, now],
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      const inserted = await this.#db.query(
        `INSERT INTO approval_requests (id, state, fingerprint, expires_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (fingerprint) WHERE state IN ('pending','approved') DO NOTHING RETURNING *`,
        [entry.id, entry.state, entry.fingerprint, entry.expiresAt],
      );
      if (inserted.rows[0]) return toEntry(inserted.rows[0]);
      const open = await this.#db.query(
        `SELECT * FROM approval_requests WHERE fingerprint = $1 AND state IN ('pending','approved')`,
        [entry.fingerprint],
      );
      if (open.rows[0]) return toEntry(open.rows[0]);
      // It stopped being open between the two statements: insert again.
    }
    throw new Error('The request could not be opened.');
  }

  async get(id: string): Promise<Entry | undefined> {
    const { rows } = await this.#db.query('SELECT * FROM approval_requests WHERE id = $1', [id]);
    return rows[0] && toEntry(rows[0]);
  }

  async move(id: string, from: State, to: State, patch: Partial<Pick<Entry, 'approver' | 'result'>> = {}): Promise<boolean> {
    const { rowCount } = await this.#db.query(
      `UPDATE approval_requests SET state = $3, approver = coalesce($4, approver), result = coalesce($5::jsonb, result)
       WHERE id = $1 AND state = $2`,
      // Wrapped, so that a result of null or a bare string survives the round trip.
      [id, from, to, patch.approver ?? null, patch.result === undefined ? null : JSON.stringify({ value: patch.result })],
    );
    return rowCount === 1;
  }
}
