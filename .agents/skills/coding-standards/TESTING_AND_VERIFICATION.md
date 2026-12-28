# Testing and Verification

Tests should prove behavior through the same interfaces callers use. Confidence comes from observable outcomes at real seams, not from spying on implementation details.

## Vocabulary

**Behavior Test** — A test that asserts observable input/output behavior through a module's public interface or intentional system seam.

**Real Seam Test** — A test that replaces behavior through an intentional production seam: constructor-injected dependency, Effect service/layer, local database, in-memory or mock adapter, or runtime-provided binding.

**Mock Adapter** — A test adapter passed in through a seam, usually built from `vi.fn()`, that returns controlled results and records its calls. It is not a module mock.

**Property Test** — A test that checks a general property across generated inputs rather than only examples.

**Arbitrary** — A Fast-Check generator for valid or intentionally invalid test values, preferably colocated with the domain module it supports.

**Risk-Matched Evidence** — Verification proportionate to the changed behavior and its consequences, as defined by the [completion criterion](#verification-completion-criterion).

## Non-negotiables

- Tests assert observable outcomes: returned values/failures, persisted state, emitted messages, rendered responses, calls to a mock adapter at a system boundary, or runtime effects.
- Tests do not depend on private helpers, internal call order, or incidental implementation structure when behavior can be tested through the interface.
- Do not use module-patching APIs such as `vi.mock`, `jest.mock`, or equivalents.
- Do not spy on real objects with `vi.spyOn`, `jest.spyOn`, or equivalents.
- Mock only at system boundaries: external APIs, time, randomness, and sometimes the database or file system (prefer a local database). Do not mock your own modules or anything you control. ([tdd: when to mock](https://github.com/mattpocock/skills/blob/f3fc5632f401156837ee3872f14fe33ccf1024ea/skills/engineering/tdd/mocking.md#L3-L14))
- When replacing behavior, replace it through a real seam.
- Production External Adapter Modules are tested through the same service-facing interface callers use.
- Tests that make deterministic claims control time, randomness, IDs, external dependencies, and cancellation when those inputs affect the outcome.
- A test must fail when the claimed behavior is absent.

## Verification completion criterion

Verification is complete when every material changed behavior, invariant, failure path, boundary, async behavior, persistence/runtime assumption, or user-visible consequence has proportionate evidence through the caller-facing interface or representative runtime.

If a representative environment is unavailable, name the unproven claim instead of presenting a lower-level test as proof.

## Strong defaults

Start with the smallest set of caller-level tests that proves the selected behavior. Reuse existing coverage when it provides the needed evidence. Add a unit test only when it proves important behavior that an end-to-end test cannot check well. Write it before the code change it tests, never after.

Use the defaults below to select a method for a specific evidence gap. One test can cover several related requirements. A listed test type does not require additional coverage when existing tests already prove the behavior.

- Prefer e2e tests for critical user flows.
- Prefer integration tests through real seams for External Adapter Modules and Service Module orchestration.
- When caller-level coverage cannot check a pure domain invariant well, use a focused behavior or property test.
- Use property tests for parsers, smart constructors, state machines, serialization round trips, normalization, idempotence, and lawful combinators when properties express the invariant better than examples.
- Colocate tests with the owning module using `.test.ts` / `.test.tsx` unless the repository has an established different layout.
- In Vite+ projects, run tests through `vp test` and import ordinary test APIs from `vite-plus/test` unless Effect-specific testing applies.
- In non-Effect Vitest property tests, use the project-standard Fast-Check integration such as `@fast-check/vitest`.
- For established Effect responsibilities, use `@effect/vitest` and Effect Schema-derived generation as described in [`EFFECT.md`](EFFECT.md).

## Behavior through interfaces

Prefer:

```ts
const result = await passwordReset.requestReset(email);

expect(result).toEqual(ok({ delivery: "queued" }));
expect(emails.send).toHaveBeenCalledWith({ to: email, template: "reset" });
```

The mock adapter is passed in through the production seam, and its `vi.fn()` calls are the record.

A mock adapter proves local decisions against the adapter contract. It does not prove actual transport, service identity, member authorization, serialization, or remote effects. When those contracts change, verify the affected caller path in a representative environment. State any remaining evidence gap.

Avoid:

```ts
const sendSpy = vi.spyOn(emailProvider, "send");
await passwordReset.requestReset(email);
expect(sendSpy).toHaveBeenCalledWith(...);
```

Assert calls on a mock adapter when the call is the behavior under test, such as an email sent or a payment charged. Assert on returned values and state for everything else.

## No module mocks

Avoid:

```ts
vi.mock("../send-email", () => ({ sendEmail: vi.fn() }));
```

Prefer explicit seams:

```ts
const emails = { send: vi.fn().mockResolvedValue(ok()) };
const passwordReset = new PasswordReset(users, emails, clock);
```

Module mocks patch hidden dependencies. They encourage code without seams and tests coupled to implementation structure.

## Risk-matched evidence

Match evidence to risk:

- **Focused changes** verify changed behavior through the owning module interface.
- **Elevated changes** also verify affected external, persistence, concurrency, or runtime seams.
- **Critical/high-consequence flows** verify the end-to-end flow when a representative environment exists.

Apply the [completion criterion](#verification-completion-criterion) at each risk level. Do not demand tests just because lines changed. Prefer the highest-confidence proof that remains proportionate.

## Domain behavior and properties

Parsers, smart constructors, transitions, and pure decisions need evidence of their important behavior. When caller-level tests cannot check that behavior well, use focused behavior tests. Choose properties when a general invariant provides stronger evidence than individual examples:

```ts
it.prop("normalization is idempotent", [emailAddressArbitrary], (email) => {
  expect(EmailAddress.normalize(EmailAddress.normalize(email))).toEqual(EmailAddress.normalize(email));
});
```

Valid arbitraries construct through production parsers/schemas/smart constructors or derive from them. Do not bypass invariants to create convenient test data.

Generate invalid boundary inputs when testing rejection, but do not label them valid domain values.

## Persistence behavior

When correctness depends on SQL, schema constraints, transactions, migrations, or query semantics, use a representative local database.

Use the database engine and configuration relevant to the claim. For repositories that use Drizzle with SQLite, in-memory `better-sqlite3` can verify behavior that does not depend on a managed runtime. Run the real schema migrations and exercise the production External Adapter Module through its service-facing interface.

A mock or in-memory adapter is not proof of SQL/schema/transaction behavior. SQLite tests do not prove another database engine's behavior. Local database tests do not prove managed-service permissions or networking.

## Runtime behavior

Use representative runtimes for the platform contracts being changed:

- the deployed container or function entrypoint and its configuration;
- workload credentials, IAM permissions, and member authorization;
- network routing and private service access;
- managed storage, queue delivery, event sources, and workflow execution;
- serialization and context across service boundaries.

Local Node, container, and emulator tests prove only the behavior they exercise. They do not establish deployed AWS permissions, networking, event-source wiring, or managed-service behavior. When the claim depends on those contracts, verify the affected caller path against the actual configured services in an authorized representative environment. AWS documents these limits in its [testing guide](https://docs.aws.amazon.com/lambda/latest/dg/testing-guide.html).

Use controlled test state and the existing verification path. Do not deploy or create resources solely because this standard requires runtime evidence. If the required environment or authorization is unavailable, report the exact unproven claim.


## Boundary and failure evidence

Changed parsers verify accepted and rejected shapes.

Changed projections verify intended consumer-facing output.

Changed codecs verify owned directions and round trips when both directions are owned.

Changed expected-failure, cancellation, retry, idempotency, or compensation paths are tested by observing semantic outcomes, not internal calls.

For a changed service boundary, verify the relevant identity, authorization, state lifecycle, and failure behavior through the affected caller path. Include denied operations and existing state where the contract requires them.

For operations with effects, test uncertain outcomes such as a completed mutation followed by a lost response. Include overlapping activity when it can affect correctness. Use controlled test state. Do not shadow effectful operations against live business state.

## Test integrity

Avoid:

- tests that only execute a path without assertions;
- returning `false` from a property callback without making the test fail;
- snapshots that do not encode stable semantics;
- retries that hide flakiness;
- mutable fixture state leaking through shared layers/resources.

## Rejected framings

- **"It's a unit test, so module mocks are fine."** The seam matters more than the test label.
- **"We tested the private helper."** Callers use the module interface; tests should too.
- **"Coverage went up."** Coverage is not behavior evidence.
- **"A mock adapter proves database behavior."** Mock adapters prove External Adapter Module contract behavior, not SQL semantics.
- **"Local tests prove AWS integration."** Only the exercised local behavior is proven. Verify AWS permissions, networking, and managed-service behavior in the relevant environment.

## Review checklist

Use this as the final scan after applying the rules above; the rule source of truth remains in the relevant sections.

- Exporting internals just to test them.
- Spying on real objects instead of passing a mock adapter through a seam.
- Skipping rejected parser cases.
- Bypassing smart constructors in test factories.
- Not running real migrations in persistence tests.
- Claiming runtime-hop serialization works without running in the runtime.
- Forgetting to control clocks, random IDs, cancellation, or External Adapter Modules.
