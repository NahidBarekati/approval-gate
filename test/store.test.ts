// The same rules for every store. PostgreSQL runs only when TEST_DATABASE_URL is set.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { MemoryStore, PostgresStore, SCHEMA, type Entry, type Store } from '../src/gate.ts';

function contract(name: string, create: () => Promise<Store>, skip: boolean | string = false) {
  const entry = (fingerprint: string = randomUUID()): Entry => ({ id: randomUUID(), state: 'pending', fingerprint, expiresAt: 2_000 });

  test(`${name}: many instances asking at once open one request`, { skip }, async () => {
    const store = await create();
    const fingerprint = randomUUID();
    const opened = await Promise.all(Array.from({ length: 20 }, () => store.open(entry(fingerprint), 1_000)));
    assert.equal(new Set(opened.map((e) => e.id)).size, 1);
  });

  test(`${name}: an expired request is not reused`, { skip }, async () => {
    const store = await create();
    const first = await store.open(entry('old-' + name), 1_000);
    const second = await store.open({ ...entry('old-' + name), expiresAt: 9_000 }, 3_000);
    assert.notEqual(second.id, first.id);
  });

  test(`${name}: only one of many moves from the same state succeeds`, { skip }, async () => {
    const store = await create();
    const { id } = await store.open(entry(), 1_000);
    const moved = await Promise.all(Array.from({ length: 20 }, () => store.move(id, 'pending', 'approved', { approver: 'sara' })));
    assert.equal(moved.filter(Boolean).length, 1);
    assert.equal((await store.get(id))?.approver, 'sara');
  });

  test(`${name}: the result comes back as it was`, { skip }, async () => {
    const store = await create();
    for (const result of [{ ok: true }, 'text', 0, null, [1, 2]]) {
      const { id } = await store.open(entry(), 1_000);
      await store.move(id, 'pending', 'done', { result });
      assert.deepEqual((await store.get(id))?.result, result);
    }
  });
}

contract('memory', async () => new MemoryStore());

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url });
  await pool.query(SCHEMA);
  after(() => pool.end());
  contract('postgres', async () => new PostgresStore(pool));
} else {
  contract('postgres', async () => new MemoryStore(), 'TEST_DATABASE_URL is not set');
}
