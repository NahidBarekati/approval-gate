// A local page to play both sides: the agent that asks and runs, and the person who approves.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createGate, Refused, type Action } from '../src/gate.ts';

const gate = createGate({ secret: randomBytes(32).toString('hex') });
const page = readFileSync(new URL('./web.html', import.meta.url));

const requests = [
  { agent: 'support-bot', tool: 'refund', args: { order: 'A-17', cents: 4900 } },
  { agent: 'ops-bot', tool: 'delete_records', args: { table: 'sessions', olderThanDays: 90 } },
  { agent: 'sales-bot', tool: 'send_email', args: { to: 'customer@example.com', template: 'renewal' } },
].map((action: Action) => ({ action, ticket: '' }));
for (const request of requests) request.ticket = (await gate.request(request.action)).ticket;

const steps: Record<string, (action: Action, ticket: string) => Promise<unknown>> = {
  approve: (action, ticket) => gate.approve(ticket, 'you', action),
  reject: (action, ticket) => gate.reject(ticket, 'you', action),
  run: (action, ticket) => gate.execute(ticket, action, async (key) => `done, idempotency key ${key.slice(0, 8)}`),
  tamper: (action, ticket) => gate.execute(ticket, { ...action, args: { ...(action.args as object), extra: true } }, async () => 'done'),
};

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.setHeader('content-type', 'text/html; charset=utf-8').end(page);
    return;
  }
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && req.url === '/requests') {
    res.end(JSON.stringify(requests.map(({ action }) => action)));
    return;
  }
  // The custom header keeps other websites from posting here: a browser asks permission first, and gets none.
  const [, index, step] = /^\/requests\/(\d+)\/(\w+)$/.exec(req.url ?? '') ?? [];
  const request = requests[Number(index)];
  if (req.method !== 'POST' || req.headers['x-demo'] !== '1' || !request || !Object.hasOwn(steps, step!)) {
    res.writeHead(404).end('{}');
    return;
  }
  try {
    const result = await steps[step!]!(request.action, request.ticket);
    res.end(JSON.stringify({ ok: true, message: result ?? `${step}d` }));
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    res.end(JSON.stringify({ ok: false, message: error.message }));
  }
});

const port = Number(process.env.PORT ?? 4319);
server.listen(port, '127.0.0.1', () => console.log(`Open http://127.0.0.1:${port}`));
