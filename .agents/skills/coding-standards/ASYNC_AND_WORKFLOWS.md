# Async and Workflows

Async code needs clear ownership of cancellation, promises, concurrency, retries, transactions, and durable progress. Choose concurrency and recovery mechanisms from the operation's requirements.

## Vocabulary

Use the shared [runtime vocabulary](VOCABULARY.md#runtime-and-observability-language) for Caller-Owned Cancellation Lifetime and Detached Work.

**Cancellable Options** — A final options object such as `{ readonly signal?: AbortSignal }`, leaving room for timeout, retry, trace, and idempotency options.

**Floating Promise** — A promise created without being awaited, returned, collected by a concurrency primitive, or handed to explicit detached-work machinery.

**Retry-Safe Command** — A mutating operation whose repeated execution after retry/redelivery/crash does not duplicate or contradict side effects.

**Atomic Transition Guard** — A persistence-level guarded update/transaction that applies a lifecycle transition only from legal prior states.

## Non-negotiables

- A received cancellation signal reaches every downstream cancellable operation.
- Lower-level modules do not replace the caller's cancellation lifetime with a hidden `AbortController` or timeout.
- New cancellable interfaces accept cancellation in a final options object, not positional signals or boolean flags.
- Every promise is awaited, returned, collected, or handed to explicit detached-work machinery.
- Detached work identifies owner, lifetime, cancellation behavior, rejection handling, and observability.
- Concurrent work must be independent and respect ordering, backpressure, rate limits, resource limits, transactions, workflows, and external contracts.
- Before serializing work, check whether each operation can own its data. For genuinely shared state, protect the transition that must stay consistent. A process-local lock cannot coordinate separate workers on different hosts.
- User-sized, database-sized, file-sized, queue-sized, or otherwise unbounded collections use bounded concurrency.
- Retried mutating commands define how repeated execution avoids duplicate resources, transitions, messages, and external side effects.
- Retried create operations do not allocate a fresh logical identity.
- Do not hold database transactions open across network calls or long-running work.

## Cancellation

Async work that waits on I/O, timers, retries, queues, subprocesses, workflows, resource acquisition, or long computation should accept caller-owned cancellation when the runtime supports it.

Use **Cancellable Options**: a final options object that can grow without changing positional parameters.

```ts
type FindUserOptions = {
  readonly signal?: AbortSignal;
};

await users.findActiveByEmail(email, { signal });
```

Avoid positional or boolean cancellation:

```ts
findUser(email, signal);
findUser(email, true); // not cancellation
```

Propagate the signal:

```ts
await fetch(url, { signal });
await retry(operation, { signal });
await sleep(delay, { signal });
```

If a dependency cannot accept `AbortSignal`, check before and after the call and document the limitation:

```ts
signal?.throwIfAborted();
const result = await dependency.call();
signal?.throwIfAborted();
```

Classify cancellation before wrapping unknown failures as ordinary dependency errors.

## Promise ownership

Prefer collecting created promises immediately. For small known-size collections:

```ts
await Promise.allSettled(items.map(processItem));
```

For user-sized, database-sized, file-sized, queue-sized, or otherwise unbounded collections, collect work through the shared bounded-concurrency primitive.

Avoid:

```ts
items.map(processItem); // floating promises
void sendEmail(user);   // unowned detached work
```

Detached work goes through the runtime/project mechanism:

```ts
runDetached(sendWelcomeEmail(user), { signal, logger });
```

The mechanism must own rejection handling and observability.

## Concurrency

Choose concurrency when independent work can overlap within the operation's resource and failure limits. Use sequential execution when ordering, a shared resource, or the caller contract requires it. Check for accidental latency from sequential awaits:

```ts
for (const user of users) {
  await sendWelcomeEmail(user); // hidden waterfall unless serialization is required
}
```

For a small, known-size set of independent operations, start the work together:

```ts
const results = await Promise.allSettled([
	loadProfile(userId, { signal }),
	loadPreferences(userId, { signal }),
]);
```

Use `Promise.all` only when all results are required and one rejection should reject the aggregate. It provides no transaction or rollback guarantee. `Promise.all` does not cancel peer work; pass cancellation through `AbortSignal` or a cancellable primitive when peers should stop.

Use `Promise.allSettled` when successes remain useful, failures need per-item reporting/classification, or peers should continue after one failure.

## Bounded concurrency

Small known-size collections can use `Promise.allSettled`. Unbounded or user/data-sized collections need an explicit limit chosen from the bottleneck:

- external API rate limit;
- database pool size;
- CPU cost;
- memory pressure;
- runtime/platform limits.

Prefer one shared primitive:

```ts
await mapConcurrentBounded(users, { concurrency: emailProviderConcurrency }, sendEmail);
```

Avoid magic limits:

```ts
await mapConcurrentBounded(users, { concurrency: 10 }, sendEmail);
```

Choose a limit from the known resource constraint. A limit of one is valid when work must be serialized. Keep cancellation and promise ownership intact at every limit.

## Retry-safe commands

Assume mutating HTTP commands, especially `POST` creates, can be delivered more than once. Clients, proxies, workers, queues, and humans can repeat requests after timeouts or lost responses. Duplicate delivery is a design constraint, not permission to replay an uncertain effect.

A create operation must not allocate a fresh identity on retry and create a duplicate logical resource. Choose the controls needed for its resource, state, and effect boundaries:

- client/request idempotency key;
- client-provided natural ID plus unique constraint;
- persisted replay record;
- deduplication/inbox record;
- state-machine transition guard;
- transactional outbox/inbox.

Prefer:

```txt
receive CreatePayment(idempotencyKey)
  -> transaction: create/replay payment + outbox record
  -> deliver outbox after commit
```

Avoid:

```txt
insert payment
call payment provider
```

An outbox preserves delivery intent across a crash; it does not make the external effect safe to repeat. A completed external call followed by a lost response still needs a downstream idempotency contract or outcome reconciliation before replay.

## Partial success and uncertain outcomes

A timeout, cancellation, or lost response does not prove that a mutation failed. Business effects can succeed before history, progress, or response delivery fails. Record which owner can determine the operation's outcome from durable state or the downstream system.

Before a retry or executor fallback, use that evidence or an existing idempotency contract to prevent duplicate effects. Do not switch executors and repeat the command merely because the first response is missing. If the outcome cannot be determined, report uncertainty and assign recovery to an explicit owner.

When adding a rollout or recovery control, name the decision it controls. Define behavior for missing or stale evaluations and work already in progress. Disabling new work does not undo effects or establish that active work has stopped.

## Atomic transition guards

For retry/concurrency-exposed lifecycle transitions, use guarded persistence operations:

```sql
UPDATE invoices
SET state = 'paid', paid_at = ?
WHERE id = ? AND state = 'sent'
```

Avoid stale read then unconditional write as the only guard:

```txt
row = SELECT invoice
if row.state == sent
  UPDATE invoice SET state = paid
```

Retries should not overwrite original transition metadata like `completedAt` or `paidAt`.

Deletion semantics should be explicit: if delete is idempotent, name/document that. If the result claims whether this request deleted the entity, derive it from the atomic delete result, not a stale pre-read.

## Workflow selection

Use ordinary function calls or local database transactions for simple single-boundary operations.

Use a durable workflow, saga, or explicit orchestration record when required progress must survive process loss or recovery must coordinate effects across steps. Examples include approval waits that must survive restart and multi-service operations with required compensation.

Retries, timers, idempotency, or multiple calls alone do not establish that need. Identify the progress to preserve, legal retry behavior, and recovery owner before selecting a mechanism. Use the existing mechanism when it meets those requirements.

Durable multi-step work stores progress, retry, and compensation state outside the process. It does not rely on an in-memory call stack surviving. A workflow does not by itself make a downstream effect safe to repeat.

Do not introduce a workflow for layering when ordinary calls or transactions meet the required behavior.

## Rejected framings

- **"Fire and forget."** Detached work still needs ownership.
- **"Sequential is always safer."** Choose concurrency from ordering, resource, and failure requirements. Keep unbounded collections behind an explicit limit.
- **"POST probably won't retry."** Retrying create commands is normal.
- **"We saved before calling the API."** Save-then-call still has a crash window.
- **"Timeouts belong everywhere."** Lower-level modules compose dependency-specific timeouts with caller cancellation; they do not replace it.

## Review checklist

Use this as the final scan after applying the rules above; the rule source of truth remains in the relevant sections.

- Accepting `signal` at the top and dropping it before `fetch`, retry, sleep, or adapter calls.
- Using `Promise.all` for partial-failure batches.
- Awaiting inside loops over users/rows/files without documenting ordering or backpressure.
- Creating ad hoc pools/semaphores instead of the shared concurrency primitive.
- Retrying create operations with fresh server IDs.
- Holding transactions open while calling external services.
- Retrying or switching executors after an uncertain mutation without evidence that repeated effects are safe.
- Adding durable orchestration without a progress or recovery requirement, or leaving required durable progress only in memory.
- Adding a rollout or recovery control without defining its effect on active work and missing or stale evaluations.
