# approval-gate

[![CI](https://github.com/NahidBarekati/approval-gate/actions/workflows/ci.yml/badge.svg)](https://github.com/NahidBarekati/approval-gate/actions/workflows/ci.yml)

Human approval for AI agent actions. **What a person approved is what runs, and it runs at most once.** TypeScript, no runtime dependencies.

An agent that can send money, delete records or message customers needs more than an "Are you sure?" button. Between the approval and the call, the arguments can change, the request can be replayed, and a retry can do it twice.

```ts
const gate = createGate({ secret: process.env.GATE_SECRET! });

// The agent's side: ask.
const action = { agent: 'support-bot', tool: 'refund', args: { order: 'A-17', cents: 4900 } };
const { ticket } = await gate.request(action);

// Your signed-in route: a person sees the action and approves it.
await gate.approve(ticket, user.id, action);

// The tool runner: execute exactly that, once.
await gate.execute(ticket, action, (idempotencyKey) => payments.refund(action.args, { idempotencyKey }));
```

Try it: `npm run demo`

```
agent runs without approval        Refused: pending
a person approves                  ok
agent changes the amount           Refused: changed
agent runs the approved action     refunded (idempotency key 10c678c4)
agent retries (no second refund)   refunded (idempotency key 10c678c4)
```

## Play both sides in the browser

`npm run web`, then open the printed address. Approve a request yourself, and try to make the agent cheat.

<img src="docs/web-demo.jpg" width="508" alt="Three agent requests; a changed argument and a run without approval are refused">

## What it guarantees

| Risk | What happens |
|---|---|
| Arguments change after approval | Refused: the signed ticket holds a hash of agent, tool and arguments |
| A ticket is forged or edited | Refused: HMAC-SHA256, compared in constant time |
| An old approval is used later | Refused: every request expires (default 10 minutes) |
| Retry or replay | The first result is returned; the action does not run again |
| Two workers at once | One claims the request; the other is refused |
| The agent approves itself | Refused |
| The action throws half way | Marked `failed` and never retried: the side effect may have happened |
| The agent asks twice | One open request, so one approval card |

## What you still have to do

- **Authenticate the approver.** The gate records who approved; it cannot know who is calling `approve`.
- **Keep `approve` away from the agent.** Put it behind your own signed-in route.
- **Use a shared store with more than one instance.** `MemoryStore` is for one process; `PostgresStore` is for several (see below).
- **Pass on the idempotency key.** If the process dies while an action runs, the request stays `running`. Only the service you called knows whether it happened.

## Storage

`Store` is a small repository interface with two adapters, and [one test suite](test/store.test.ts) runs against both.

```ts
await pool.query(SCHEMA);
const gate = createGate({ secret, store: new PostgresStore(pool) });
```

One open request per action is a partial unique index; a state change is a conditional `UPDATE`.

## Run the tests

```bash
npm test
```

Needs Node.js 22.18 or later, which runs TypeScript directly.
