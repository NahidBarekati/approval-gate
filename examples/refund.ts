import { randomBytes } from 'node:crypto';
import { createGate, Refused, type Action } from '../src/gate.ts';

const gate = createGate({ secret: randomBytes(32).toString('hex') });
const action: Action = { agent: 'support-bot', tool: 'refund', args: { order: 'A-17', cents: 4900 } };
const pay = async (idempotencyKey: string) => `refunded (idempotency key ${idempotencyKey.slice(0, 8)})`;

const attempt = async (label: string, work: () => Promise<unknown>) => {
  try {
    console.log(label.padEnd(34), await work() ?? 'ok');
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.log(label.padEnd(34), error.message);
  }
};

const { ticket } = await gate.request(action);
await attempt('agent runs without approval', () => gate.execute(ticket, action, pay));
await attempt('a person approves', () => gate.approve(ticket, 'sara', action));
await attempt('agent changes the amount', () => gate.execute(ticket, { ...action, args: { order: 'A-17', cents: 490_000 } }, pay));
await attempt('agent runs the approved action', () => gate.execute(ticket, action, pay));
await attempt('agent retries (no second refund)', () => gate.execute(ticket, action, pay));
