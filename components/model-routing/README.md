# Dynamic model routing catalog

Multi-dimensional model capability catalog ([`catalog.json`](catalog.json)), JSON Schema ([`catalog.schema.json`](catalog.schema.json)), validator/resolver ([`catalog.mjs`](catalog.mjs)), scheduled audit runner ([`refresh-catalog.mjs`](refresh-catalog.mjs)), and tests ([`catalog.test.mjs`](catalog.test.mjs)).

## Capability dimensions

- **`workType`**: normalized capability task (`triage`, `classify`, `explore`, `research`, `implement`, `review-code`, `review-security`, `unblock`, `simplify`, `tidy`, `scan-architecture`, `mutation-test`, `analyze-telemetry`).
- **`capabilityTier`**: `economy` (Haiku / Flash-Lite / mini), `standard`, or `frontier`.
- **`workload`**: execution shape (`fast-triage`, `bounded-classification`, `patch-authoring`, `code-review`, `security-audit`, `high-context-synthesis`, `deep-reasoning`).
- **Providers**: managed cloud providers (`anthropic`, `openai`, `google`) linked via `circuitBreakerSwitch` to canonical circuit-breaker switches in [`switches.json`](../configuration-switches/switches.json), plus self-hosted open-weights providers (`ollama`, `vllm`, `openai-compatible`) configured via `endpointEnvVar`.

## Validation

```sh
node --test components/model-routing/catalog.test.mjs
node components/model-routing/catalog.mjs
```

## Admission evidence

- **Live consumer:** `melodic-software/standards` (`npm run test:model-routing`, `npm run lint:model-routing`, and `.github/workflows/maintenance-refresh-model-catalog.yml`).
- **Owner and outcome:** Owned by `melodic-software/standards`. Centralizes multi-dimensional provider/tier/workload routing and open-weights support outside per-workflow hardcoded model literals. Rollback removes `components/model-routing/` and `.github/workflows/maintenance-refresh-model-catalog.yml`.
- **Delivery boundary:** Catalog schema, data, and offline cross-manifest validator live in `standards`; runtime provider health probing and catalog refresh PR authoring belong to downstream automation workflows once provider credentials are wired.
- **Alternatives and overlap:** `components/configuration-switches/` owns org/repo provider circuit breakers; `model-routing` validates declared `circuitBreakerSwitch` bindings against `switches.json` and maps `(workType, capabilityTier, workload)` to ordered candidates without duplicating switch state.
- **Operational fit:** Offline read-only JSON validation (~20 ms) with zero required third-party packages; `maintenance-refresh-model-catalog.yml` runs scheduled schema, switch-linkage, and catalog-readiness validation with read-only permissions and emits a structured summary.
- **Upstream health & legal/security fit:** First-party catalog JSON and Node standard library only.
- **Update path:** Validated on schedule via `maintenance-refresh-model-catalog.yml` and updated via pull requests.
- **Verification:** `catalog.test.mjs` verifies JSON Schema compliance (Ajv Draft 2020-12 when available or `check-jsonschema`), `"economy"` tier coverage (Haiku/Flash-Lite/mini), open-weights provider validation (`ollama`, `vllm`, `openai-compatible`), cross-manifest `switches.json` circuit-breaker binding, and candidate resolution ordering.
