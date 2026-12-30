# Runtime matrix

Normative organization language versions, automation runtimes, and consumed native static-analysis binaries across `standards`, `ci-workflows`, and consuming repositories. All links are absolute because consuming repositories read indexed files from `main`.

## Language and runtime targets

| Surface | Normative language / runtime | Notes |
| --- | --- | --- |
| Scripts, CLIs, and Actions automation | TypeScript 7 / Node 24 | Default runtime for Actions composite helpers, schemas, and policy tooling. Each repository pins TypeScript in its `package.json` and chooses its Node version there with `engines`. Only `ci-workflows`, `dotfiles` and `standards` keep an exact version in `.node-version`, each with its own version bump |
| Cloud services and high-throughput CLI tools | Go | Used where single static binaries or concurrent control-plane daemons fit best |
| .NET services and IaC tooling | C# / .NET 11 (+ .NET 10 LTS where platform-pinned) | Target .NET 11 by default; pin .NET 10 LTS only where external Azure or hosting runtimes require an LTS target. Each repository pins the exact SDK in `global.json` |
| Linting and static analysis tools | Consumed Rust / Go binaries | Consume prebuilt native linters (`biome`, `ruff`, `ast-grep`, `actionlint`, `zizmor`, `typos`, `gitleaks`, `osv-scanner`) rather than reimplementing engines |

## Related

- [`configuration-switch-naming.md`](https://github.com/melodic-software/standards/blob/main/standards/engineering/configuration-switch-naming.md): canonical environment and Actions variable switch names.
