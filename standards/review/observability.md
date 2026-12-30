# Observability review criteria

Diff-time checks for telemetry a change adds: traces, metrics, and logs. Severity labels are defined in [README.md](README.md). The instrumentation APIs differ by stack and live in the overlays; the principles below are language-agnostic and follow [OpenTelemetry](https://opentelemetry.io/docs/concepts/) semantics.

## No black boxes

New apps, services, long-lived tool servers, and non-trivial scripts expose inspectable signal, scaled to the surface's complexity and lifetime: structured logs, trace and metric hooks, or explicit progress output. The polyglot minimum for any executable surface is a meaningful exit code, an actionable error message, and correlation context across a multi-step flow. A production-reachable surface needs more than print debugging.

An app, service or other program that keeps running gives an agent the view and control a person has, as data rather than pixels. It lets an agent do six things, without a person or a screenshot in between:

- **Read its state**: the current values, and what is on screen, as data.
- **Read its events**: a live stream of what happened and in what order, such as input, requests and errors.
- **Change a value live**: a setting or tuning value, without a restart.
- **Capture a moment**: save the state at one point, so it can be loaded later.
- **Replay it**: run again from a captured moment and get the same result.
- **Act**: reach any outcome a person can reach in the interface, by command, through the same code path and access checks.

A program may leave one out when its docs say why; a missing one without a reason is a Suggestion. In a release, each one is left out or sits behind the program's access control. The [account rotation service](https://github.com/melodic-software/claude-code-account-rotation/blob/main/docs/automation-and-observability.md) shows the first three.

A program with a user interface also lets a person mark a spot in it and leave a note, saved as structured data an agent can read (the element, the state at that moment and the note) rather than a screenshot and a description. A long-running service profiles itself continuously: low-overhead CPU and memory sampling stays on in production, so a slowdown can be traced to code without reproducing it ([Ren et al., "Google-Wide Profiling", IEEE Micro 30(4), 2010](https://doi.org/10.1109/MM.2010.68)); a short-lived script needs neither. The same Suggestion rule and release access-control rule apply to both: in a release, profile output and annotation capture or read endpoints are left out or sit behind the program's access control. What these capture (snapshots, replays, annotations, profiles) is scrubbed of secrets and personal data at capture, per [security.md](security.md#secrets-and-credentials).

## Tracing

- **Spans for domain-significant work**: wrap meaningful units (handlers, cross-module calls, external I/O), not every method. Set the right span kind rather than leaving the default. Over-spanning produces noise, not insight.
- **Stable, namespaced source names**: an instrumentation source uses a unique, dotted name from its component, created once and reused. The name is the registration key downstream and must stay stable across releases.
- **Registration is not optional and fails silently**: telemetry from an unregistered source or meter is dropped with no error. Every new source and meter name is wired into the provider, in the shared configuration path so every service inherits it. A typo yields zero telemetry, not a warning.
- **Failure status on hand-written spans**: a span the code starts itself records an error status on its failure path; the status is not set automatically, so a failed operation exports as a success.
- **Do not re-instrument what a library already covers**: emitting a span for inbound HTTP, an outbound client call, or a database call that the platform already instruments double-counts timing. A domain span wraps the library span as a parent and adds business context.

## Trace context propagation

- **In-process flow is automatic, so do not break it**: context flows across awaited calls; detached background work must capture and restore it or it loses its parent.
- **Cross-boundary work links rather than force-parents**: work dequeued from a queue, or a message being consumed, links to its originating context (captured at the producer) rather than parenting under an unrelated ambient span. Non-in-process boundaries serialize and reconstruct context.

## Metrics

- **Correct instrument type**: a monotonically increasing count uses a counter, an up-and-down value (queue depth, active requests) an up-down counter, a duration a histogram, a point-in-time reading a gauge. A counter used for a value that can decrease is a defect.
- **Cheap observable callbacks**: an asynchronous (observable) instrument's callback only reads a cached, thread-safely published value. Callbacks run during collection, so one that blocks or does I/O stalls every instrument collected after it.
- **Bounded tag cardinality**: tags are low-cardinality (status, size, region), never unbounded (user identities, raw URLs, request identities). Those belong in logs and traces. A reused tag key means the same thing everywhere.

## Logging

- **Structured, actionable events**: a log call that pre-renders variable data into a message string (`f"user {id} failed"`) instead of a message template plus key-value fields, or a bare human sentence lacking the attributes needed to act on it: event type, result, actor, correlation. An interpolated string cannot be filtered or aggregated by field. Suggestion by default; Important where logs feed parsing, alerting, or dashboards, or on an error path that drives incident response. The diagnosability of an error *message*, a dropped cause or an "an error occurred", is owned by `error-handling.md` ([OpenTelemetry logs](https://opentelemetry.io/docs/concepts/signals/logs/), [OWASP logging cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)).
- **Log level appropriateness**: a failure logged below warning (an exception written at info or debug) is invisible to level-based alerting; verbose debug or info logging added inside a hot path is noise. Suggestion for the noise; Important when a real failure is logged below warning. The allocation cost of logging in a hot loop is owned by `performance.md` ([OpenTelemetry logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/)).
- **Logs to the event stream, not a self-managed sink**: new code that opens, writes, or rotates a log file, or hardcodes a local log path, instead of emitting to the process's output stream for the platform to collect: standard output, or standard error where standard output is a protocol channel (a stdio-transport server). Important on a service or container surface; Critical where the sink path will not exist or is not collected in production, silently losing telemetry; Suggestion for a local dev-only script ([the Twelve-Factor App: logs](https://12factor.net/logs)).
- **Log injection from unsanitized input**: untrusted input concatenated into a log line without neutralizing carriage returns and line feeds, or encoding for the log's output format, enabling forged entries, broken parsing, or script execution in a log viewer. Important; Critical where logs feed an alerting, audit, or SIEM pipeline or an HTML log view. `security.md` owns injection into a query or a process; this is the log-line instance ([OWASP logging cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html)).
- **Audit entries for high-risk security actions**: a changed hunk that adds or modifies a high-risk security action with no corresponding audit-log entry. The actions in scope: authentication, an authorization *failure*, a privilege or role change, or sensitive-data access. A routine successful authorization check is not an audit event; the failures and privileged grants are. Important; Critical on a compliance-bearing surface ([OWASP application logging vocabulary](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Vocabulary_Cheat_Sheet.html)).

## Semantic conventions and correlation

- **Reuse semantic conventions before inventing keys**: use the stable standard attribute names for HTTP, database, and messaging rather than minting new ones, and isolate any attribute drawn from a still-evolving convention so a future rename is contained.
- **Namespace custom attributes**: app-specific tags use a reverse-domain or app-unique prefix; never an OpenTelemetry-reserved prefix or an existing standard namespace.
- **Log-trace correlation**: high-volume diagnostics go through the logging pipeline (which captures the active trace and span identities) while the relevant span is current, so logs and traces correlate. Scrubbing secrets and personal data from a log line, or any other captured signal, is owned by [security.md](security.md#secrets-and-credentials).
- **Tenant as a correlation tag**: a multi-tenant system's logs or traces for a tenant-scoped operation omit the tenant identifier, or an async hop (message, job, event) drops it from the telemetry context, leaving cross-tenant issues impossible to isolate. This is a correlation gap, not a scoping defect; a tenant value that governs data access or an authorization decision is [multi-tenancy.md](multi-tenancy.md)'s concern instead. Metrics are excluded: with many or unbounded tenants, a raw tenant id as a metric tag is the unbounded-identity case the cardinality bar above already rules out. Correlate a tenant-scoped metric through its log/trace context, or tag it with a bounded tenant grouping (tier, plan, region) instead of the raw id.

## Sources

- [OpenTelemetry semantic conventions](https://opentelemetry.io/docs/specs/semconv/) · [logs](https://opentelemetry.io/docs/concepts/signals/logs/) · [logs data model](https://opentelemetry.io/docs/specs/otel/logs/data-model/)
- [The Twelve-Factor App: logs](https://12factor.net/logs)
- OWASP, [logging cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) · [application logging vocabulary](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Vocabulary_Cheat_Sheet.html)
- Ren et al., ["Google-Wide Profiling: A Continuous Profiling Infrastructure for Data Centers"](https://doi.org/10.1109/MM.2010.68), *IEEE Micro* 30(4), 2010
