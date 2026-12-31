# Go analysis

Strict, low-noise Go verification built from the official Go toolchain and
`golangci-lint`. The shared rules are the root-canonical
[`.golangci.yml`](../../.golangci.yml); this source slice owns its contract
fixtures, tests, and [analyzer evaluation](analyzer-evaluation.md).

## Analyzer policy

The [official v2 config][4] opts out of golangci-lint's moving default sets with
`linters.default: none` and enables exactly these reviewed analyzers:

- `errcheck` detects discarded error returns;
- `govet` runs the Go toolchain's suspicious-construct analyzers;
- `ineffassign` detects assignments whose values are never observed;
- `nolintlint` enforces the suppression contract below;
- `staticcheck` supplies Staticcheck's correctness, simplification, and style
  suites through the maintained aggregator; and
- `unused` detects unreachable declarations and values.

Keep the explicit analyzer allowlist: `standard` and `all` change as
golangci-lint changes. Run Staticcheck only through the aggregator, with no
second direct lane over the same packages. The [recorded A/B](analyzer-evaluation.md) selected the aggregator so
one versioned invocation can enforce the exact reviewed set on both supported
operating systems.

For new Go modules and diff-ratcheted packages that enforce cognitive
complexity (`gocognit`, max 15), parameters (`revive` with only its rule
`argument-limit`, max 5) and import boundaries (`depguard`, with
root-cause-fixing `desc` messages naming the owning replacement API) without
breaking existing synced baselines, the shared static-analysis check in
`ci-workflows` reads [`golangci-complexity.yml`](golangci-complexity.yml) from its
own checkout of this repository. It is not synced, so a pull request cannot
weaken the preset that judges it. That check puts this preset before a repository's
`.golangci.yml`, so the preset may differ from `.golangci.yml` only by added
linters and their settings; `go-analysis.test.sh` compares the two. Fix `gocognit` findings by
returning early, or by moving one step into a function whose name says what it does, rather
than by adding `//nolint` or `//gocognit:ignore`; extend `depguard.rules` with
package-layer deny entries naming the owning boundary API. A package that only code
below one folder may import belongs in the `internal/` folder there: the compiler refuses
every import from outside.

Every `//nolint` directive names one or more specific linters and includes a
non-empty reason, for example:

```go
legacyCall() //nolint:errcheck // Compatibility is required until API v1 is retired.
```

Keep the directive on the smallest affected line. `nolintlint` rejects blanket,
unexplained, and unused directives; configuration exclusions and broad
baselines are not an accepted substitute for fixing findings. These are the
analyzer's [documented suppression controls][5]. Repositories own their Go
version and build tags, which the shared configuration deliberately does not
override.

## Hooks

Two of the [shared hooks](../lefthook/README.md) judge the packages of the changed Go files, in
each module:

- At a commit, `standards-go` runs `golangci-lint`. It refuses a finding that the last
  commit does not hold, and a function over the complexity limit that grows, with the same
  `golangci-complexity.yml` as CI. Only if it finds something does it also check the packages as
  they were in the last commit. `checks.staticAnalysis.tools.golangci` in
  `automation.json` switches it off, here as in CI. Neither takes an `exclude` list.
- At a push, the check `go-test` of [`gh preflight`](../preflight-providers/README.md) runs the
  tests of these packages. A change that breaks another package shows in CI.
  `checks.runChecks.goTest` in `automation.json` switches it off, for example where the tests need
  a service. A test that hangs is stopped and named after three quarters of the `timeoutSeconds`
  in the [manifest](../preflight-providers/manifest.json).

The first run after a new Go version or an emptied cache compiles the dependencies too, which
took 5 to 23 seconds.

## Execution contract

The reusable workflow in `melodic-software/ci-workflows` owns installation
according to the project's [CI guidance][6],
exact tool pins, checksums, caches, and invocation. It validates the config with
`golangci-lint config verify` before running analysis. Analyzer coverage runs on
both Linux and Windows because the evaluation found real build-tag-dependent
diagnostic differences.

The surrounding Go quality contract also runs:

- [`gofmt -l`][1], [`go mod tidy -diff`][2], and [`go mod verify`][3];
- `go test -race ./...` on Linux and Windows, in accordance with the Go team's
  [race-detector guidance][7];
- committed fuzz seeds during pull-request tests, plus active fuzzing for 30
  seconds per target in the weekly and manually dispatched lane; and
- the checksum-verified `govulncheck` binary against the official
  [Go vulnerability database][8].

A call to a vulnerable symbol fails the job. So does a scan without a usable
result, whatever the cause: it is never reported as a clean scan, and the
message states the fix. [`sarif-guard.sh`][9] in `ci-workflows` owns that
classification because the component test is hermetic.

`go-analysis.test.sh` verifies `config verify`, the analyzer fixtures, the
suppression contract, and the complexity config. CI runs it with the pinned
`golangci-lint` release declared in `.github/capabilities/ci-tools/install-tool.ts`;
missing local tools produce an explicit skip locally while CI enforces the pinned set.

[1]: https://pkg.go.dev/cmd/gofmt
[2]: https://go.dev/ref/mod#go-mod-tidy
[3]: https://go.dev/ref/mod#go-mod-verify
[4]: https://golangci-lint.run/docs/configuration/file/
[5]: https://golangci-lint.run/docs/linters/configuration/#nolintlint
[6]: https://golangci-lint.run/docs/welcome/install/ci/
[7]: https://go.dev/doc/articles/race_detector
[8]: https://go.dev/doc/security/vuln/
[9]: https://github.com/melodic-software/ci-workflows/blob/main/.github/actions/govulncheck/sarif-guard.sh
