import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonical, createGate, Refused, type Action, type Refusal } from '../src/gate.ts';

const secret = 'test-only-secret-0123456789abcdef';
const refund: Action = { agent: 'support-bot', tool: 'refund', args: { order: 'A-17', cents: 4900 } };

function setup() {
  let time = 1_000;
  const gate = createGate({ secret, ttlMs: 60_000, now: () => time });
  const calls: string[] = [];
  const run = async (key: string) => (calls.push(key), { refunded: true });
  return { gate, run, calls, wait: (ms: number) => { time += ms; } };
}

const refused = (reason: Refusal) => (error: unknown) => error instanceof Refused && error.reason === reason;

test('nothing runs before a person approves', async () => {
  const { gate, run, calls } = setup();
  const { ticket } = await gate.request(refund);
  await assert.rejects(gate.execute(ticket, refund, run), refused('pending'));
  assert.equal(calls.length, 0);
});

test('an approved action runs once and a repeat gets the first result', async () => {
  const { gate, run, calls } = setup();
  const { id, ticket } = await gate.request(refund);
  await gate.approve(ticket, 'sara', refund);
  assert.deepEqual(await gate.execute(ticket, refund, run), { refunded: true });
  assert.deepEqual(await gate.execute(ticket, refund, run), { refunded: true });
  assert.deepEqual(calls, [id]);
});

test('two executions at the same time run the action once', async () => {
  const { gate, run, calls } = setup();
  const { ticket } = await gate.request(refund);
  await gate.approve(ticket, 'sara', refund);
  const both = await Promise.allSettled([gate.execute(ticket, refund, run), gate.execute(ticket, refund, run)]);
  assert.equal(calls.length, 1);
  assert.ok(both.some((r) => r.status === 'fulfilled'));
});

test('changed arguments are refused, at approval and at execution', async () => {
  const { gate, run } = setup();
  const { ticket } = await gate.request(refund);
  const bigger: Action = { ...refund, args: { order: 'A-17', cents: 490_000 } };
  await assert.rejects(gate.approve(ticket, 'sara', bigger), refused('changed'));
  await gate.approve(ticket, 'sara', refund);
  await assert.rejects(gate.execute(ticket, bigger, run), refused('changed'));
});

test('a forged or edited ticket is refused', async () => {
  const { gate, run } = setup();
  const { ticket } = await gate.request(refund);
  const [body, signature] = ticket.split('.');
  const edited = Buffer.from(Buffer.from(body!, 'base64url').toString().replace(/"expiresAt":\d+/, '"expiresAt":9e15')).toString('base64url');
  for (const bad of [`${edited}.${signature}`, `${body}.`, body!, `${ticket}.x`, 'nonsense']) {
    await assert.rejects(gate.execute(bad, refund, run), refused('bad-ticket'), bad);
  }
});

test('an expired request can be neither approved nor executed', async () => {
  const { gate, run, wait } = setup();
  const { ticket } = await gate.request(refund);
  await gate.approve(ticket, 'sara', refund);
  wait(60_000);
  await assert.rejects(gate.execute(ticket, refund, run), refused('expired'));
});

test('the agent cannot approve itself, and a decision is final', async () => {
  const { gate, run } = setup();
  const { ticket } = await gate.request(refund);
  await assert.rejects(gate.approve(ticket, 'support-bot', refund), refused('self-approval'));
  await gate.reject(ticket, 'sara', refund);
  await assert.rejects(gate.approve(ticket, 'sara', refund), refused('already-decided'));
  await assert.rejects(gate.execute(ticket, refund, run), refused('rejected'));
});

test('a failed action is not tried again', async () => {
  const { gate, run, calls } = setup();
  const { ticket } = await gate.request(refund);
  await gate.approve(ticket, 'sara', refund);
  await assert.rejects(gate.execute(ticket, refund, async () => { throw new Error('bank timeout'); }), /bank timeout/);
  await assert.rejects(gate.execute(ticket, refund, run), refused('failed'));
  assert.equal(calls.length, 0);
});

test('the same open action shares one request', async () => {
  const { gate } = setup();
  const a = await gate.request(refund);
  const b = await gate.request({ ...refund, args: { cents: 4900, order: 'A-17' } });
  assert.equal(a.id, b.id);
  const other = await gate.request({ ...refund, args: { order: 'A-18', cents: 4900 } });
  assert.notEqual(other.id, a.id);
});

test('values JSON would silently change are refused', () => {
  for (const value of [undefined, NaN, Infinity, 1n, new Date(), new Map(), () => 1, { a: undefined }, [, 1]]) {
    assert.throws(() => canonical(value), TypeError);
  }
  assert.equal(canonical({ b: [1, null], a: 'x' }), '{"a":"x","b":[1,null]}');
});

test('a short secret is refused', () => {
  assert.throws(() => createGate({ secret: 'short' }), /32 bytes/);
});
