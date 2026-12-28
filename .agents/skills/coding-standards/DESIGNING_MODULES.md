# Designing Modules

Design deep modules: cohesive behavior behind low-burden interfaces at intentional seams. A module earns its keep when it contains cohesive complexity or owns a required boundary.

## Vocabulary

Shared module terms — **Module**, **Interface**, **Implementation**, **Seam**, **Domain Module**, **Service Module**, **Adapter**, **External Adapter Module**, **Deep Module**, **Accidental Interface**, **Functional Core**, and **Imperative Shell** — live in [`VOCABULARY.md`](VOCABULARY.md).

This file uses these local terms:

**Depth** — Caller leverage per unit of interface burden. Deep modules hide substantial behavior behind cohesive interfaces.

**Leverage** — What callers get when one interface gives them a lot of capability.

**Locality** — What maintainers get when behavior, invariants, bugs, and verification concentrate in one place.

## Apply this file

When designing or changing a module, check all touched concerns:

- depth and deletion test;
- interface burden;
- dependency category;
- existing External Adapter Module reuse or extension;
- functional core / imperative shell boundary;
- resource ownership.

The module-design pass is complete when each touched concern is either satisfied or named as a compatibility constraint.

## Deep vs shallow

Deep module:

```txt
┌─────────────────────┐
│  Small, cohesive    │  callers learn little
│  interface          │
├─────────────────────┤
│  Substantial        │  implementation owns policy,
│  implementation     │  sequencing, invariants
└─────────────────────┘
```

Shallow abstraction:

```txt
┌──────────────────────────────┐
│ Wide/pass-through interface  │ callers still learn everything
├──────────────────────────────┤
│ Thin forwarding wrapper      │ little policy or translation
└──────────────────────────────┘
```

Use the deletion test. If deletion removes only forwarding code and no required boundary, the module adds no needed behavior. If deletion spreads required behavior across callers, keep that behavior together.

A pass-through entrypoint can still own a required service boundary, such as authentication, routing, or failure containment. Name that responsibility. Forwarding alone does not justify another module.

## Domain Modules, Service Modules, and External Adapter Modules

These terms describe responsibilities. They do not require a separate class, file, or layer for each responsibility. Use the smallest structure that keeps ownership clear.

Use the standards terms by responsibility:

- **Domain Module** — owns a domain concept, invariant, value behavior, parser, predicate, transition, or pure decision. It belongs in the functional core and does not perform I/O or hide dependencies.
- **Service Module** — owns a cohesive use case, workflow, or service capability. It composes Domain Modules and interfaces implemented by External Adapter Modules through explicit dependencies, sequences effects, owns use-case policy, classifies dependency failures, and returns typed outcomes.
- **External Adapter Module** — owns framework, protocol, persistence, runtime, SDK, or third-party translation and mechanics. It converts between external shapes and service/domain contracts, including inbound adapters such as HTTP/RPC/queue handlers and outbound adapters such as storage, email, payment, or platform integrations.

A Service Module answers "what should this use case do next?" An External Adapter Module answers "how do we speak HTTP, SQL, Stripe, AWS, a queue, or another boundary?"

Despite the word "service," pure domain behavior that does not depend on external capabilities or sequence effects remains a Domain Module under these standards. Effect Services/Tags/Layers are dependency-provisioning mechanisms; they can implement Service Modules or External Adapter Modules, but the term **Service Module** names the orchestration responsibility.

## Non-negotiables

- A module owns one cohesive capability, concept, or policy.
- A module interface provides leverage by hiding implementation choices, invariants, ordering, and incidental steps.
- Interfaces do not force callers to understand unrelated methods, raw DTOs, hidden side effects, nullable state bags, or implementation ordering that the module can own.
- Dependency-bearing modules accept dependencies through intentional seams rather than hidden globals.
- Modules depend on the smallest meaningful behavior they use.
- New service/domain designs compose behavior through modules and explicit dependencies rather than inheritance, except for framework-required or genuine substitutability cases.
- New libraries, patterns, External Adapter Modules, Service Modules, and abstractions require a project convention audit first.
- Raw framework/platform bindings stay at composition seams or tightly local External Adapter Modules.
- Entrypoints do not duplicate business or domain policy that should be shared across protocols.
- Domain logic and pure decisions live in a functional core without hidden I/O.
- The imperative shell owns I/O sequencing, persistence, external calls, telemetry, time, randomness, and dependency failure classification.

## Strong defaults

- Outside Effect, use constructor injection for class-based modules with dependencies. Supply explicit dependencies to function-based modules at the composition seam.
- Within an established Effect responsibility, load [`EFFECT.md`](EFFECT.md) and use Effect Services/Tags/Layers rather than dependency bags.
- Avoid ad hoc `deps` bags passed through service calls; concentrate dependency ownership in a Service Module or composition root.
- Use narrow structural dependency types at the consuming Service Module.
- Service Modules depend on narrow, behavior-shaped interfaces they consume; External Adapter Modules implement those interfaces at composition seams.
- Reuse an existing External Adapter Module through a narrow interface when it already provides the needed behavior.
- Extend an External Adapter Module only when the new method fits its cohesive capability and changes for the same reason.
- Create a new External Adapter Module only when reuse or extension would create bad coupling or an accidental interface.
- Record a new production External Adapter Module / Service Module decision in an ADR when it introduces a new external dependency, platform capability, persistence model, runtime boundary, or dependency-provisioning pattern. Skip the ADR for test-only mock adapters, one-file framework glue that translates no policy, or adding methods to an established cohesive adapter.
- Keep small ubiquitous generic helpers in `prelude.ts`; keep domain/service policy out of `prelude.ts`.
- Use parsed, domain-specific authorization inputs such as `AdminUser`, `Session`, `Principal`, `DeployCredential`, or `CommandActor`; avoid generic `AccessContext` unless it is established architecture or deliberate domain vocabulary.
- Inject/pass time, randomness, and ID generation when they affect service behavior.
- Use Web Crypto or runtime-equivalent crypto randomness for production randomness; do not use `Math.random()` for security, identifiers, sampling, fairness, or consequential user-visible outcomes.

## Interface design

Ask:

- Can the caller say what they want rather than orchestrate steps?
- Can the module own validation, parsing, retries, projections, or ordering?
- Can the dependency surface shrink to only what this module uses?
- Does the interface expose DTOs or platform details that belong behind an External Adapter Module?
- Would tests naturally exercise the same interface callers use?

Avoid exposing internal steps as public surface just because tests want them.

## Dependencies and seams

Prefer narrow dependency interfaces at the consumer:

```ts
type UsersForPasswordReset = {
  findActiveByEmail(email: EmailAddress): Promise<Result<ActiveUser, UserLookupError>>;
};

export class PasswordReset {
  constructor(private readonly users: UsersForPasswordReset) {}
}
```

A wider concrete External Adapter Module can still satisfy it:

```ts
export class PostgresUsers {
  findActiveByEmail(...) { ... }
  findById(...) { ... }
  updateProfile(...) { ... }
}
```

Avoid requiring a mega-repository because one concrete External Adapter Module happens to expose it.

Also avoid interface confetti:

```ts
interface FindUserByEmail {
  findActiveByEmail(email: EmailAddress): Promise<Result<ActiveUser, UserLookupError>>;
}
```

A one-method named interface is useful only when the seam is meaningful; do not create one for every class by habit.

## External Adapter Module and Service Module reuse audit

Before adding an External Adapter Module or Service Module, name the immediate behavior or boundary it must support. Check whether another proposed component creates the need.

If the need remains, inspect existing modules:

1. Can an existing External Adapter Module satisfy the needed narrow dependency type as-is?
2. Would adding a method to an existing External Adapter Module preserve cohesion and change for the same reason?
3. Would a new External Adapter Module better represent a separate capability?
4. Can an existing Service Module own the orchestration without becoming less cohesive?

If a meaningful new External Adapter Module or Service Module remains, record what was checked and why reuse/extension did not fit.

## Dependency categories

Use the dependency category to choose the seam and test strategy:

1. **In-process** — pure computation or memory. Merge modules only when cohesive ownership and a concrete caller benefit justify it. Test directly through the module interface.
2. **Local-substitutable** — a local substitute supports the behavior under test, such as PGLite or an in-memory filesystem. Use it for that behavior. Keep the dependency seam internal unless callers need it. Verify unsupported database or runtime claims with [representative evidence](TESTING_AND_VERIFICATION.md#persistence-behavior).
3. **Remote but owned** — your own service across a network. Reuse a suitable existing client or operation boundary. Define a new port only when that boundary does not meet the caller's needs. Production uses a transport adapter. For local caller-decision tests, use an in-memory or mock adapter.
4. **True external** — third-party services. Inject a port. For local caller-decision tests, use a mock adapter through that seam. Do not use module mocks or spies on real objects.

Give each external operation its own adapter function, such as `getUser(id)` and `createOrder(data)`, not one generic `fetch(endpoint, options)`. Then each mock returns one shape, and test setup needs no conditional logic. ([tdd: SDK-style interfaces](https://github.com/mattpocock/skills/blob/f3fc5632f401156837ee3872f14fe33ccf1024ea/skills/engineering/tdd/mocking.md#L37-L58))

A required trust or runtime boundary can justify a seam with one implementation. Otherwise, build shared abstractions from repeated concrete needs. Three copies are a heuristic, not a quota. Compare the behavior and reasons for change before extracting an abstraction.

A production adapter and a test mock do not establish repeated production demand. A mock adapter can prove local caller decisions. It cannot prove the real transport, authentication, or remote effects. Match integration evidence to the boundary that changed.

## Functional core and imperative shell

Functional core contains:

- domain logic;
- parsers and smart constructors;
- state transitions;
- combinators and decisions.

It avoids:

- I/O;
- hidden dependencies;
- ambient time/randomness/IDs;
- framework types;
- thrown expected failures.

Imperative shell contains:

- input parsing;
- effect sequencing;
- persistence and external calls;
- dependency failure classification;
- telemetry;
- time, randomness, IDs;
- entrypoint and External Adapter Module glue.

Entrypoints authenticate and parse. Shared authorization policy lives in domain/service behavior and receives a parsed, domain-specific authorization input like `AdminUser`, `Session`, `Principal`, `DeployCredential`, or `CommandActor`.

## Helpers and prelude

Shared helpers are small, stable, genuinely domain-independent, and reused. Use precise helper module names like `string-case.ts` or `array.ts`.

`prelude.ts` may hold tiny ubiquitous generic helpers/capabilities:

- `casesHandled`, `shouldNeverHappen`, `notYetImplemented`;
- `Redacted`;
- common `Result` helpers;
- `Clock`, `Random`, `IdGenerator` and default implementations;
- shared concurrency/cancellation helpers.

Do not put domain invariants, service policy, or miscellaneous convenience piles in `prelude.ts`.

## Data and write ownership

Decide data access, data ownership, write responsibility, and data relocation separately. A new service may use an existing store without taking ownership or creating another write path. Keep business rules and authorization with the domain that owns them.

For a changed write path, name which component commits each business effect and which component owns recovery. Preserve identity, serialization, expiry, deletion, and related event behavior. Shared access does not justify concurrent writers. Use the operation-specific recovery rules in [`ERROR_HANDLING.md`](ERROR_HANDLING.md).

## Resource ownership

Resource creation and cleanup belong in bootstrap, composition roots, imperative shell code, or managed runtime layers. Imported modules should not start servers, open connections, register handlers, read env, or perform I/O at import time except in true entrypoints.

Avoid mutable singletons. If a framework requires singleton-like behavior, isolate it at the boundary.

## Rejected framings

- **"A Service Module per noun."** A module is justified by cohesive behavior, not naming symmetry.
- **"A repository per table."** Persistence External Adapter Modules expose service/domain capabilities, not raw table mirrors.
- **"An interface for every class."** Seams are for variation, translation, and real substitution.
- **"Deps bags are flexible."** Dependency bags spread ownership and hide module contracts.
- **"The controller can own business policy."** Entrypoints translate protocols; shared policy belongs in Domain Modules or Service Modules.
- **"Math.random is fine for IDs."** Consequential randomness uses crypto randomness behind an injectable capability.

## Review checklist

Use this as the final scan after applying the rules above; the rule source of truth remains in the relevant sections.

- Adding a new Service Module without checking existing Service Modules and External Adapter Modules.
- Passing raw framework `Request`, AWS SDK clients, database rows, or DTOs into Service Modules.
- Creating pass-through wrappers that only rename another API.
- Hiding `Date.now()`, `new Date()`, `crypto.randomUUID()`, or `Math.random()` in service logic.
- Exporting internal helpers to make tests easier.
- Putting domain policy in `utils.ts`, `helpers.ts`, or `prelude.ts`.
