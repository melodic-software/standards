# guidance

Advisory engineering positions weighed during interviewing, designing, planning, building, reviewing, or operating. Nothing here is binding; reviews cite these as advisory findings only. Binding rules live in [`../standards/`](../standards/README.md).

Read only the files whose row matches the task. Each `File` resolves relative to this directory.

## Guidance index

| Surface | Applies when | File |
|---|---|---|
| product.product-discovery | product strategy, user research, problem framing, prototyping, prioritization, outcome roadmaps, engineering ethics | product/product-discovery.md |
| product.requirements | user stories, use cases, specs, acceptance criteria, example mapping, scope, pitches | product/requirements.md |
| product.usage-analytics | product metrics, funnels, A/B experiments, feature impact | product/usage-analytics.md |
| domain.bounded-contexts | bounded contexts, context maps, core vs supporting domains, legacy coexistence | domain/bounded-contexts.md |
| domain.domain-model | entities, value objects, aggregates, consistency boundaries, domain events, invariants, business rules | domain/domain-model.md |
| domain.ubiquitous-language | glossary, domain vocabulary, conflicting business terms | domain/ubiquitous-language.md |
| architecture.architecture-styles | monolith vs services, layered, hexagonal, clean, event-driven, serverless, microkernel (plug-in), CQRS | architecture/architecture-styles.md |
| architecture.architecture-decisions | ADRs, one-way doors, quality trade-offs, build vs buy, technology or vendor selection, lock-in, technical standards, sunk cost, architecture reviews, ATAM | architecture/architecture-decisions.md |
| architecture.architecture-views | C4, context diagrams, arc42, viewpoints, UML, system landscape, application portfolio | architecture/architecture-views.md |
| architecture.architecture-evolution | evolvability, legacy replacement, strangler fig, platform migration, architecture decay, reverse engineering, fitness functions, governance, drift | architecture/architecture-evolution.md |
| architecture.quality-attributes | quality-attribute scenarios, NFRs, ISO/IEC 25010, maintainability, flexibility, conceptual integrity | architecture/quality-attributes.md |
| design.module-boundaries | modularity, reusability, replaceability, analysability, circular dependencies, package layout, coupling, monorepo dependency rules | design/module-boundaries.md |
| design.third-party-dependencies | adding or choosing libraries, pinning, lock files, version ranges, framework or runtime upgrades, automated updates, abandoned dependencies | design/third-party-dependencies.md |
| design.abstraction | modifiability, extensibility, adaptability, leaky interfaces, deep vs shallow modules, information hiding, design by contract, complexity, static type design, generics | design/abstraction.md |
| design.state-machines | state machines, statecharts, allowed transitions, status fields, XState, in-process workflow states | design/state-machines.md |
| design.testability | testability, seams, humble object, dependency injection for tests, test-induced design damage | design/testability.md |
| design.object-oriented | classes, interfaces, responsibilities, composition vs inheritance, polymorphism, SOLID, dependency injection, type switches | design/object-oriented.md |
| design.design-patterns | GoF patterns (factory, observer, strategy, decorator), POSA patterns, language idioms | design/design-patterns.md |
| design.error-handling | exceptions vs result types, validation, guard clauses, error codes, error wrapping and context, resource cleanup, lifetimes, RAII, finalizers | design/error-handling.md |
| design.concurrency | threads, locks, async/await, races, deadlocks, actors, memory models | design/concurrency.md |
| design.refactoring | code smells, technical debt, splitting classes or functions, named refactorings, duplicated logic, DRY, SSOT | design/refactoring.md |
| design.legacy-code | legacy code without tests, characterization tests, sprout and wrap, dependency-breaking, Chesterton's fence | design/legacy-code.md |
| clarity.readability | formatting, comments, function length, style guides, style consistency, formatter and lint rules | clarity/readability.md |
| clarity.naming | naming conventions for identifiers, files, and APIs, renames, cross-repo terminology renames | clarity/naming.md |
| clarity.documentation | README, tutorial, how-to, reference docs, changelog, design doc, explainer, wiki | clarity/documentation.md |
| user-interface.usability | learnability, operability, user error protection, user engagement, self-descriptiveness, user flows, forms, feedback, user error messages, usability heuristics, CLI output, settings screens, sound/haptics, keyboard shortcuts | user-interface/usability.md |
| user-interface.internationalization | i18n, l10n, translation, locales, date/number/currency formats, plural rules, RTL, message catalogs | user-interface/internationalization.md |
| user-interface.accessibility | WCAG, ARIA, screen readers, keyboard navigation, contrast, reduced motion, accessibility audits, ADA, Section 508, EN 301 549, EAA, VPAT | user-interface/accessibility.md |
| user-interface.visual-design | design tokens, design systems, typography, spacing, animation, responsive layout, breakpoints, theming, dark mode | user-interface/visual-design.md |
| user-interface.frontend | component structure, client state, CSS architecture, SSR vs CSR, micro-frontends, desktop/mobile clients, browser support | user-interface/frontend.md |
| integration.api-design | interoperability, REST, gRPC, GraphQL, endpoints, webhooks, pagination, API versioning, backward compatibility, breaking changes, public library surfaces, API gateways, JSON, Protobuf, Avro, OpenAPI, AsyncAPI, client SDKs | integration/api-design.md |
| integration.messaging | queues, topics, event streams, message brokers, outbox, consumers, event schemas | integration/messaging.md |
| data.schema | tables, documents, keys, normalization, dimensional models, temporal data, event sourcing, storing time zones/locales/translations | data/schema.md |
| data.data-storage | database selection, indexes, storage engines, query plans, SQL semantics, object stores, full-text search, relevance ranking | data/data-storage.md |
| data.schema-migrations | adding/renaming/removing columns or fields, backfills, expand-and-contract, schema versions | data/schema-migrations.md |
| data.persistence | ORMs, repositories, unit of work, N+1 queries, data mappers, session state storage | data/persistence.md |
| data.distributed-coordination | consensus, leader election, Paxos, Raft, distributed locks, clocks, event ordering, membership, failure detection, distributed transactions, 2PC, single-active-instance | data/distributed-coordination.md |
| data.analytical-data | warehouse, lakehouse, ETL, pipelines, stream processing, CDC, data products, data mesh | data/analytical-data.md |
| data.data-governance | data contracts, data quality checks, lineage, non-personal data retention, artifact/log/cache cleanup, ownership | data/data-governance.md |
| performance.performance-analysis | response time, latency, profiling, benchmarks, tail latency, load tests, USE method | performance/performance-analysis.md |
| performance.resource-efficiency | resource utilization, allocations, algorithms, data structures, batching, page load, Core Web Vitals, memory use | performance/resource-efficiency.md |
| performance.caching | caches, cache invalidation, CDN, cache-aside, memoization | performance/caching.md |
| reliability.fault-tolerance | resilience, retries, timeouts, circuit breakers, bulkheads, failover, redundancy, idempotency, transient vs permanent errors, cells, fault injection, fallbacks, provider outages | reliability/fault-tolerance.md |
| reliability.overload-protection | traffic spikes, load shedding, backpressure, rate limiting, queue-based load leveling, thundering herds, DoS mitigation, quotas, cascading failures | reliability/overload-protection.md |
| reliability.incident-response | outages, on-call, runbooks, incident command, postmortems, problem management, blameless review, Hanlon's razor | reliability/incident-response.md |
| security.secure-design | threat modeling, attack surface, defense in depth, secure defaults, zero trust, usable security controls | security/secure-design.md |
| security.authentication | login, password hashing, MFA, passkeys, brute force, credential stuffing, lockout, throttling, sessions, tokens, OIDC, SAML, SSO, webhook verification, non-human identities | security/authentication.md |
| security.authorization | access control, roles, permissions, RBAC, ABAC, least privilege, token scopes, OAuth 2.0 delegated access, production access, audit trails, non-repudiation | security/authorization.md |
| security.secrets | encryption at rest/in transit, API keys, credentials, vaults, rotation, signing keys, hashing, secret scanning, false positives | security/secrets.md |
| security.supply-chain | dependency CVEs, SBOM, SLSA, signing, provenance, package registries, OpenSSF Scorecard, CI/CD workflow security | security/supply-chain.md |
| security.security-operations | attack detection, security logging/alerting, SIEM, intrusion detection, incident response, compromised keys/accounts, breach notification, OWASP A09 | security/security-operations.md |
| security.privacy | personal data, GDPR, consent, data minimization, personal data retention, PII, right to erasure, automated decisions (GDPR Art. 22), HIPAA PHI | security/privacy.md |
| security.security-compliance | SOC 2, ISO/IEC 27001, PCI DSS, HIPAA Security Rule, NIST CSF, SSDF, SAMM, SDL, CIS controls, NIS2, Cyber Resilience Act, audits, assurance cases | security/security-compliance.md |
| correctness.verification-strategy | faultlessness, test levels, test pyramid, risk-based testing, verification before done, QA process, cost of quality, defect classification, change-impact test selection | correctness/verification-strategy.md |
| correctness.test-design | assertions, fixtures, test structure/naming, test smells, property-based tests, contract tests, snapshot tests, boundary-value analysis, equivalence partitioning, decision tables | correctness/test-design.md |
| correctness.test-driven-development | TDD, red-green-refactor, test-first, BDD | correctness/test-driven-development.md |
| correctness.test-effectiveness | coverage, mutation testing, fault seeding | correctness/test-effectiveness.md |
| correctness.formal-methods | model checking, TLA+, state invariants, proofs | correctness/formal-methods.md |
| correctness.debugging | bugs, stack traces, flaky tests, reproduction, crashes, hangs | correctness/debugging.md |
| delivery.source-control | commits, commit messages, branching, merging, trunk-based development, monorepo history, git worktrees | delivery/source-control.md |
| delivery.build-pipelines | CI, build steps, build speed, quality gates, ratchets, build-once-and-promote, runners, concurrency limits, test parallelism, static analysis, pre-commit hooks, merge queues, stuck runs, release engineering | delivery/build-pipelines.md |
| delivery.code-review | PR review practice, PR size, time to merge, reviewer load | delivery/code-review.md |
| delivery.release-rollout | deployability, canary, blue-green, progressive exposure, rollback, release trains, change approval, dry runs, launch checklists, package publishing, CD, GitOps | delivery/release-rollout.md |
| delivery.feature-toggles | feature flags/toggles, dark launch, kill switches, flag cleanup/debt | delivery/feature-toggles.md |
| delivery.release-versioning | SemVer, CalVer, EffVer, version selection, deprecation policy, changelog versioning | delivery/release-versioning.md |
| operations.observability | logs, metrics, traces, OpenTelemetry, dashboards, instrumentation, telemetry cost, health/readiness/liveness checks | operations/observability.md |
| operations.alerting | alerts, paging, alert fatigue, SLO burn-rate alerts, alert routing | operations/alerting.md |
| operations.infrastructure-as-code | IaC, Terraform, provisioning, environments, dev/prod parity, configuration drift, CMDB | operations/infrastructure-as-code.md |
| operations.operational-work | toil automation, operability, runbook automation, routine ops chores | operations/operational-work.md |
| operations.hosting | VMs, containers, Kubernetes, orchestrators, serverless runtimes, cron jobs, portability, installability, shared-host co-existence | operations/hosting.md |
| operations.internal-platform | platform engineering, golden paths, self-service, internal developer platforms | operations/internal-platform.md |
| operations.cloud-services | cloud accounts, subscriptions, landing zones, well-architected reviews, service limits, cloud governance | operations/cloud-services.md |
| operations.runtime-configuration | config files, env vars, precedence, twelve-factor config, per-environment settings | operations/runtime-configuration.md |
| operations.operating-cost | FinOps, rightsizing, reserved capacity, cost per request, cost optimization, budgets, data transfer cost | operations/operating-cost.md |
| team.work-planning | estimates, forecasts, work breakdown, roadmaps, sprints, Shape Up, project risk | team/work-planning.md |
| team.work-item-flow | WIP limits, Kanban, batch size, queues, retrospectives, lean, value stream mapping, SDLC models | team/work-item-flow.md |
| team.collaboration | pairing, mob programming, InnerSource, open-source maintenance/contributions | team/collaboration.md |
| team.engineering-metrics | DORA metrics, SPACE, flow metrics, Goodhart's law | team/engineering-metrics.md |
| team.developer-experience | local loops, onboarding, dev setup, tooling friction, cognitive load, hot reload, workspace hygiene | team/developer-experience.md |
| ai.prompting | prompts, system prompts, AGENTS.md/CLAUDE.md, skill authoring, output format instructions | ai/prompting.md |
| ai.context-engineering | long sessions, context limits, compaction, memory, progressive disclosure, context poisoning, prompt caching, token budgets | ai/context-engineering.md |
| ai.tool-use | tool schemas, MCP servers, tool descriptions, minimal tool sets | ai/tool-use.md |
| ai.agent-design | agent loops, planning, subagents, orchestration, routing, handoffs, AI reviewers, workflow patterns, agent tracing, model/effort selection, agent harnesses | ai/agent-design.md |
| ai.model-evaluation | eval suites, graders, LLM judges, benchmarks | ai/model-evaluation.md |
| ai.model-security | prompt injection, agent permissions, sandboxing, side-effect guards, PII output filters, guardrails, OWASP LLM/Agentic Top 10, OWASP Agent Control Standard | ai/model-security.md |
| ai.responsible-ai | AI governance, impact assessments, fairness/bias, user transparency, manipulation/exploitation, EU AI Act, NIST AI RMF, ISO/IEC 42001 | ai/responsible-ai.md |
| ai.coding-agents | coding-agent workflow, delegation, oversight, team AI adoption | ai/coding-agents.md |
| ai.harness-configuration | agent settings layering, hooks, permission rules/modes, plugins/skills/MCP setup, session model/effort, harness upgrades, agent scaffolding | ai/harness-configuration.md |
