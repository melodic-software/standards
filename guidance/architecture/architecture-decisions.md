# Architecture decisions

## Design

- Prefer designs that make a choice cheap to reverse. Take the simple path for choices that can change cheaply; spend analysis before committing only on the ones that stay hard to reverse.
- Benchmark a one-way door against the pre-agent baseline, the state of the art, and published forecasts of six months to five years, labeled as forecasts. Treat a claimed model limitation as a hypothesis until an eval on a current model confirms it.
- Choose tools in this order: native platform features used as far as the official docs allow, then a popular existing tool you research and test, and custom building only where nothing fits. An existing tool that covers most of the need (guide value about 90%, our judgment) beats a custom one. Use the tools that build and check code directly, without a wrapper; inside the product, give a dependency that is likely to change a thin adapter ([contracts by capability](https://github.com/melodic-software/standards/blob/main/standards/engineering/architecture-and-design.md#deep-modules-with-contracts-by-capability)). For a shared component, the component lifecycle describes the [comparison of three candidates](https://github.com/melodic-software/standards/blob/main/docs/component-lifecycle.md#admission-evidence). Pick by measured fitness, not fashion. When a vendor ships a feature that overlaps in-house tooling, decide per piece in a decision matrix whether to keep, go hybrid or migrate fully. Avoid depending on a single provider's terms or host: build fallbacks and make locations configurable.
- Adopt no tool, hyped or not, until its required use cases and edge cases pass your own tests, learned from fundamentals rather than hype. State definitively what it gets you. Make a trial's bar for failing as strict as its bar for passing, and record why a candidate failed. Default to the option with the best demonstrated output; keep a weaker one supported but not as the default.

## Design and review

- Base every decision on facts, measurements and the current consensus of authoritative sources, and state the basis. Treat claims from agents, experts and benchmarks as hypotheses. A fact about a product's own behavior or interface rests on its owner's current official source; a comparative, performance or self-serving claim from that owner needs independent corroboration. A design choice rests on the canonical source that defines the pattern and its recognized experts, with dissent noted; no source count is fixed. Prove choices on your own workloads. Merge overlapping approaches into one consensus design, and fold in the good parts of outside ideas rather than adopting them wholesale.
- Nothing is justified by existing. Reason the design out from the problem, not from the current implementation. Inventory the building blocks and data already available, and challenge incumbent structure, conventions, records and tools. Recheck incumbent tools on a schedule, including what the community uses most. Keep a convention unchanged when the only reason to change it is to suit another tool.

## Design and plan

- Add a mechanism, artifact or process only when a real consumer and evidence of value exist. Prefer the simpler option. Check designs for overengineering at interview and plan time, and weigh each proposal for the drift and maintenance it invites.
- Before building out, pin down the format and framework, poke holes in the design, measure it and run a small trial. For hard design or naming choices, generate at least three alternatives and have unbiased judges pick before a human approves. Keep a change only on evidence, and revert failures with a documented post-mortem.

## Design and build

- Write, change and delete ADRs under the binding [architecture decision records](https://github.com/melodic-software/standards/blob/main/standards/engineering/architecture-decision-records.md) standard. Docs change in the same change as the code they describe.
