# Architecture and design

The structural defaults for production code. SOLID, fail-fast, and immutability are assumed as the baseline; this convention states the architecture-level choices a senior engineer makes by default. These are reasoning-only. Analyzer components can enforce some boundary rules mechanically, but the design judgment behind them is yours. The diff-time review counterparts live in `../review/architecture.md`.

## Dependency direction

Dependencies point inward, toward the domain. A core layer depends on nothing; the domain depends only on core; the application layer depends on core and domain; infrastructure depends on all of the inner layers, and the inner layers never depend on infrastructure. The domain stays free of framework, persistence, and transport concerns. Where the toolchain can assert this (an analyzer, an architecture test), let it; the rule holds whether or not a tool watches it.

## Feature and vertical-slice organization

Organize by feature, not by technical bucket. A feature owns its request, handler, response, validation, and mapping together. Avoid top-level `Controllers/`, `Services/`, `Models/` folders that scatter one feature across the tree. Each module is one bounded context: cohesive inside, loosely coupled to its peers, exposing contracts rather than reaching into another module's internals.

## Deep modules with contracts by capability

A module hides much behind a small, simple interface: "interface should be much simpler than the implementation" ([Ousterhout](https://web.stanford.edu/~ouster/cgi-bin/cs190-winter18/lecture.php?topic=modularDesign)). Choose the smallest unit that owns one whole capability, not the smallest file. Splitting a capability into shallow pieces that callers must assemble adds complexity.

Contracts are designed and split by capability: what a caller needs done, not how or with what. For a volatile or external dependency, such as a vendor, storage or transport, the side that needs the capability owns the contract and adapters implement it. A shared unit owns [its own contract](https://github.com/melodic-software/standards/blob/main/standards/engineering/code-organization.md#one-way-dependency-direction). A contract names no vendor type, table, file path, engine object, transport detail or vendor error. The test for a leak: the implementation can be replaced without changing the contract or its callers.

## Composition over inheritance

Prefer interfaces, delegation, and decorators over deep class hierarchies. Keep inheritance shallow, roughly two levels beyond the language root, and reach for it only where it names a real relationship. Legitimate hierarchies exist (a shared template-method base across a family, framework base types, pattern roles); a hierarchy grown only to share scaffolding across three similar classes is better expressed as composition or a shared helper.

## Talk to immediate collaborators (Law of Demeter)

An object talks to its direct collaborators, not through them. Reaching-through chains that walk an object graph couple a caller to structure it should not know. This is acceptable within a single aggregate or a fluent builder; across module or layer boundaries it is a serious smell.

## Let the framework call you (Hollywood Principle)

Depend on abstractions and let the container, framework, or pipeline invoke your code: dependency injection, event handlers, middleware, decorator chains. Directly constructing services, chaining static calls, or pulling dependencies from a service locator inverts this. It is the runtime expression of the Dependency Inversion principle.

## Model expected failures as results, not exceptions

A failure the caller can reasonably anticipate is a return value, not a thrown exception: validation, a broken business rule, not-found, conflict. Reserve exceptions for infrastructure failures and programmer bugs. Modeling operations as explicit success-or-failure tracks (railway-oriented programming, after [Wlaschin](https://fsharpforfunandprofit.com/rop/)) lets callers compose and short-circuit without a control-flow exception for an outcome that was always possible. Aggregate multiple failures (validation, for instance) rather than stopping at the first where it helps the caller. At the transport boundary, map each failure to its appropriate status.

## Command orchestration and consistency boundaries

- **A command does not call another command.** Nested handler invocation introduces coupling through the dispatch indirection. Shared logic belongs in a domain or application service, not in a second command.
- **Application services orchestrate; command handlers do one operation.** Multi-step work that spans aggregates, such as a batch import or a cross-aggregate workflow, belongs in an application service that injects domain services and repositories directly.
- **Batch work bypasses per-item handlers.** Importing a thousand records is not a thousand dispatched commands; it validates at the batch boundary, applies domain logic, and persists in bulk.
- **One transaction, one aggregate.** A command operates within a single aggregate's consistency boundary. Cross-aggregate coordination uses domain events in the same transaction, or integration events with an outbox for eventual consistency. Reach for a saga or process manager only when multi-step failure needs compensation.

## Configurable by default, within reason

Values that vary by environment, deployment, or operator preference belong in external configuration through the framework's own mechanism, not baked into source. Externalized settings ship with documented, safe defaults; secrets and machine-specific overrides stay out of tracked files. The counterweight is YAGNI: a single implementation with no realistic variance stays inline. A plugin framework or option bag for one value that never varies is over-engineering.

## Operational change without an outage

Configuration, feature flags, certificates, and code reach production without an outage. The outcome is the requirement; the mechanism is deliberately plural. Either the process offers an in-process reload path the platform provides, or processes are disposable behind rolling replacement, the [twelve-factor default](https://12factor.net/disposability): fast startup, graceful shutdown on SIGTERM that finishes or returns in-flight work, stateless and share-nothing so any instance can die at any moment ([processes](https://12factor.net/processes)), and robust against sudden non-graceful death. Do not build ad-hoc hot-swap machinery in a stack not designed for it; a platform with native hot-code upgrade follows that platform's own discipline instead (Erlang/OTP [release handling](https://www.erlang.org/doc/system/release_handling.html) and its appup/relup packaging is the reference case). Certificate and key rotation is additionally a lifecycle hazard. The [expiry and rotation bars](https://github.com/melodic-software/standards/blob/main/standards/review/timebombs.md#expiry) own it. Dev-time hot reload is developer tooling and out of scope here.

## Open for extension, closed for modification

When behavior varies along an axis you keep editing, such as a new provider or a new branch in shared dispatch, prefer adding through registration, strategy, or injection over editing the closed core each time. The tell is the *edit-to-extend* smell: a change that adds a variant by inserting another `if` or `case` into existing code. The counterweight, again, is YAGNI: do not build an extension point for a variation nobody can name.

## Testable by design

Structure code so meaningful tests are possible without heroic setup. Keep complex domain logic out of handlers and controllers that also do I/O. A humble-object or functional-core split lets the logic be unit-tested directly. Inject at volatile boundaries so substitutable behavior can be substituted. This is *not* "interface everything": abstractions exist for substitutability, not ceremony, and an in-process managed dependency often tests better against a real instance than a mock.

## Use design patterns when they solve a real problem

A pattern earns its place by solving a problem the code actually has. Before introducing one, ask whether the code has the specific problem the pattern addresses, or will have it through a variation someone can name; "it might need this someday" is YAGNI. Patterns are a vocabulary for problems you have, not a default for every class. When each common pattern fits, and when it is over-engineering, is in [design-for-change.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/design-for-change.md#pattern-fit), which also holds the diff-checkable rules for change impact.

## Sources

- Evans, *Domain-Driven Design*; Vernon, *Implementing Domain-Driven Design*: aggregate and consistency boundaries
- The Twelve-Factor App: [IX. Disposability](https://12factor.net/disposability), [VI. Processes](https://12factor.net/processes)
- Erlang/OTP: [Release Handling](https://www.erlang.org/doc/system/release_handling.html)
- Wlaschin: [Railway-Oriented Programming](https://fsharpforfunandprofit.com/rop/)
- Feathers, *Working Effectively with Legacy Code*: seams and the humble object
- Ousterhout, *A Philosophy of Software Design* ([PDF](https://milkov.tech/assets/psd.pdf)): deep modules, configuration parameters
- Khorikov, *Unit Testing Principles, Practices, and Patterns*: testable architecture
