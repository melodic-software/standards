# Dynamic model routing catalog

Multi-dimensional model capability catalog ([`catalog.json`](catalog.json)), JSON Schema ([`catalog.schema.json`](catalog.schema.json)), validator/resolver ([`catalog.mjs`](catalog.mjs)), scheduled audit runner ([`validate-catalog-summary.mjs`](validate-catalog-summary.mjs)), and tests ([`catalog.test.mjs`](catalog.test.mjs)).

## Capability dimensions

- **`workType`**: normalized capability task (`triage`, `classify`, `explore`, `research`, `implement`, `review-code`, `review-security`, `unblock`, `simplify`, `tidy`, `scan-architecture`, `mutation-test`, `analyze-telemetry`).
- **`capabilityTier`**: `fast` (Haiku / Flash-Lite / mini), `balanced`, or `frontier`.
- **`workload`**: execution shape (`fast-triage`, `bounded-classification`, `patch-authoring`, `code-review`, `security-audit`, `high-context-synthesis`, `deep-reasoning`).
- **Providers**: managed cloud providers (`anthropic`, `openai`, `google`) linked via `circuitBreakerSwitch` to canonical circuit-breaker switches in [`switches.json`](../configuration-switches/switches.json), plus self-hosted open-weights providers (`ollama`, `vllm`, `openai-compatible`, or custom kebab-case hosts) configured via `endpointEnvVar`.

## Validation

```sh
node --test components/model-routing/catalog.test.mjs
node components/model-routing/catalog.mjs
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:model-routing`, `npm run lint:model-routing`, and `.github/workflows/refresh-model-catalog.yml`).
- **Owner and outcome:** Owned by `melodic-software/standards`. Centralizes multi-dimensional provider/tier/workload routing and open-weights support outside per-workflow hardcoded model literals. Rollback removes `components/model-routing/` and `.github/workflows/refresh-model-catalog.yml`.
- **Delivery boundary:** Catalog schema, data, and offline cross-manifest validator live in `standards`; runtime provider health probing and catalog refresh PR authoring belong to downstream automation workflows once provider credentials are wired.
- **Alternatives and overlap:** `components/configuration-switches/` owns org/repo provider circuit breakers; `model-routing` validates declared `circuitBreakerSwitch` bindings against `switches.json` and maps `(workType, capabilityTier, workload)` to ordered candidates without duplicating switch state.
- **Operational fit:** Offline read-only JSON validation (~20 ms); `refresh-model-catalog.yml` runs scheduled schema, switch-linkage, freshness/staleness, and multi-provider security fallback validation with read-only permissions and emits a structured summary.
- **Upstream health & legal/security fit:** First-party catalog JSON and Node standard library only.
- **Update path:** Validated on schedule via `refresh-model-catalog.yml` and updated via pull requests.
- **Verification:** `catalog.test.mjs` verifies JSON Schema compliance (Ajv Draft 2020-12 against `schemas/v1/domain-enums.schema.json`), `fast`/`balanced`/`frontier` tier alignment, multi-provider `review-security` fallback, open-weights provider validation (`endpointEnvVar`, `openWeights` parity), cross-manifest `switches.json` circuit-breaker binding, and freshness checks.
