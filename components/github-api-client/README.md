# GitHub API client

Canonical GitHub REST/GraphQL retry, credential-redacting request, and conditional-read runtime distributed via the `github-api-client` component in `distribution/sync-manifest.yml`.

## Files

- `retry-core.mjs`: Pure retry helpers (`networkFailure`, `errorLabel`, `isGraphQLRead`, `brokenText`, `RESEND_ONCE`, `ATTEMPT_TIMEOUT_MS`, `SERVER_RETRY_DELAYS_MS`) and `createRetryCore(rateGuard)` factory with injected `api-rate-guard` primitives (zero external relative imports).
- `github-request-core.mjs`: `GitHubError`, `CREDENTIAL_SHAPES`, `redactText`, `failedAnswer`, `responseDetail` (always redacting the active token and known credential patterns), `detailSuffix`, `isFault`, `githubHeaders`, `requestGitHub`, and `paginate`.
- `github-client-core.mjs`: `ETAG`, `LINK`, `nextLink`, `conditionalReads`, `COMMIT_PULLS_QUERY`, `commitPullsFromGraphQL`, `commitPulls` (logging HTTP status on GraphQL fallback), `graphQLReader`, and `createGitHubClientFactory({ rateGuard, defaultLatch, defaultLog })`.
- `*.test.mjs`: Contract unit tests covering retries, credential redaction, conditional ETag replay, pagination links, and GraphQL fallback.

## Consumers

- `melodic-software/ci-workflows`: `.github/scripts/standards-engines/github-api-client/*.mjs`
- `melodic-software/claude-code-plugins`: `.github/scripts/lib/standards-github-api-client/*.mjs` (via `dest-overrides`)

Validate changes locally with `npm run test:github-api-client`.
