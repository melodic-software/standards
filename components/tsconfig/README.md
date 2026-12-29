# TypeScript base

Strict, runtime-neutral TypeScript compiler defaults.

A repository with a [`shared-files.json`](../shared-files/README.md) fetches
`components/tsconfig/tsconfig.json` with it and keeps no copy. The sync delivers a
copy to the targets that list the `tsconfig` component in
[`sync-manifest.yml`](../../distribution/sync-manifest.yml), at
`.github/standards/tsconfig/tsconfig.json`.

Extend it by relative path from a project config, here from the fetched file:

```json
{
  "extends": "./.shared-files/standards/components/tsconfig/tsconfig.json",
  "compilerOptions": {
    "target": "ES2024",
    "module": "NodeNext",
    "moduleResolution": "NodeNext"
  },
  "include": ["src", "tests"]
}
```

The base owns strict type-safety switches but deliberately omits runtime floor,
module environment, source scope, output, and `noEmit`. It also omits unused
symbol checks because Biome owns those findings.

The base supports TypeScript 5.0 through 7.x. TypeScript 5.0 is the floor
because it introduced `verbatimModuleSyntax`. The range is a compiler-config
compatibility claim only; it makes none for frameworks or tools that consume
TypeScript compiler APIs. CI runs the contract test against exact
representative maintained stable patches for every supported major: 5.9.3,
6.0.3, and 7.1.2. See the official [TypeScript 5.0 release notes][1].

`fixtures/` and `tsconfig.test.sh` extend the base by relative path from an
isolated consumer, then prove strict and `noUncheckedIndexedAccess`
diagnostics.

[1]: https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html#--verbatimmodulesyntax
