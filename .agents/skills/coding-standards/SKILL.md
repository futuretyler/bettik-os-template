---
name: coding-standards
description: Applies the local TypeScript standards when designing, changing, or reviewing TypeScript code. Use it to choose the rules for the affected caller and its tests.
---

# TypeScript standards

Trace the affected call and inspect comparable code. Keep the caller's contract when nearby code breaks a rule. Fix the part you touch and report any limit that would require a wider change.

## Rules for every change

- Parse external, stored and framework data before it enters the service. Pass the parsed value inward. A cast cannot establish that a value is valid.
- Express expected failures in the return type. Keep secrets out of errors and telemetry.
- Keep platform types at the edge. Supply dependencies, including clocks and ID generators, through explicit inputs.
- Keep any necessary type escape local. Document the invariant with `SAFETY:` and hide the escape behind a precise interface.
- Await, return or collect each promise, or give it to an explicit background worker.
- Test observable results through the caller's interface. Pass test adapters through real boundaries. Do not mock modules or spy on real objects.

## Read only the topics the change touches

| Decision | Guide |
|---|---|
| How to model values, states, transitions and valid combinations | [Domain modeling](DOMAIN_MODELING.md) |
| Where to parse requests, messages, settings and storage rows, and how to project results | [Boundaries and parsing](BOUNDARIES_AND_PARSING.md) |
| How to return failures, classify exceptions and handle cancellation | [Error handling](ERROR_HANDLING.md) |
| What to log, redact, measure and trace | [Observability](OBSERVABILITY.md) |
| Which module owns a decision, dependency, adapter or resource | [Module design](DESIGNING_MODULES.md) |
| Who owns concurrent work, retries, transactions and repeated effects | [Async work and workflows](ASYNC_AND_WORKFLOWS.md) |
| Which behavior to test and what each environment can prove | [Testing and verification](TESTING_AND_VERIFICATION.md) |
| How to narrow types, handle optional fields and collections, export interfaces and run static checks | [TypeScript contracts](TYPESCRIPT_CONTRACTS.md) |
| How to use Effect services, layers, schemas and tests in a project that uses Effect | [Effect](EFFECT.md) |
| What a term in these guides means | [Vocabulary](VOCABULARY.md) |

Use a compatible local pattern first. A default in a guide does not require a new dependency, abstraction or migration. The task and repository set the scope and permissions.

[Sources for maintainers](references/sources.md)
