# Lua

Formatting and static analysis for Lua 5.1 with
[StyLua](https://github.com/JohnnyMorganz/StyLua) and
[selene](https://github.com/Kampfkarren/selene). StyLua owns layout; selene owns
correctness.

- [`stylua.toml`](stylua.toml): the format.
- [`selene.toml`](selene.toml): the lints.
- [`standards-lua.yaml`](standards-lua.yaml): the globals every repository may use.
- [`selene-std.yaml`](selene-std.yaml): the default for a repository that adds no
  globals. It only names `standards-lua` as its base.

These files are not synced. The CI check is the action `check-lua` of
`ci-workflows`, which also pins the tool versions. Here,
`_pr-language-checks.yml` runs it on these settings and their fixtures. No other
repository calls it yet, because none has Lua code. The commit hook runs by
default in [`pipeline.yaml`](../lefthook/pipeline.yaml) (`default.yaml`), with
[`lua.yaml`](../lefthook/lua.yaml) kept as a standalone slice.

One StyLua pass does not always settle: a second pass can still rewrite a nested
call. The hook repeats it. After reformatting by hand, repeat it until
`stylua --check` passes.

## Lint choices

Lints keep selene's defaults, with two adjustments:

- `high_cyclomatic_complexity = "deny"` (`maximum_complexity = 20`): caps
  per-function cyclomatic complexity so complex branches are split into cohesive
  helpers instead of suppressed.
- `multiple_statements`, `outside-limit`: StyLua owns statement layout. The lint
  reports the one-line `if` blocks and functions that
  [`collapse_simple_statement`](https://github.com/JohnnyMorganz/StyLua#options)
  makes StyLua write. StyLua splits statements that share a line any other way.

`global_usage` stays on. Reading `_G.Name` hides the name from
`undefined_variable`, so a misspelling passes. Declare the global and read it as
`Name`, in the shape shown [below](#defaults-extensions-and-overrides). Where the
name is only known at run time, keep one accessor and put the category and reason
in the line above the directive, where the
[policy ratchets](../policy-ratchets/README.md#rules) read them:

```lua
local function host_global(name)
  -- outside-limit: the host names these frames at run time
  -- selene: allow(global_usage)
  return _G[name]
end
```

Reading a fixed name through that accessor or `getfenv()` is not a fix: it clears
the lint and still hides a misspelling.

## Defaults, extensions and overrides

| Mode | What the repository commits | Result |
| --- | --- | --- |
| Default | nothing | these files alone |
| Extension | root `selene-std.yaml` with `base: standards-lua` and its own `globals` | the shared globals plus its own |
| Override | not supported | with `--config-path` and `--config` set to these files, a local `stylua.toml`, `.editorconfig` or `selene.toml` has no effect |

selene looks for every globals file in the repository's root first. Never commit
a root `selene-std.toml`, `standards-lua.*` or `lua51.*`: it silently replaces the
shared file. Put its globals in `selene-std.yaml`. `selene-std.yml` works too, but
only one of the two may exist, because selene reads only the `.yml` file then. The
CI action refuses both cases, and so does the commit hook when a Lua file is
staged.

A repository whose host adds globals declares each one with its real shape:

```yaml
base: standards-lua
globals:
  HostFrame.Show:
    args: []
  OnHostEvent:
    property: full-write
```

selene then accepts `HostFrame.Show()` and still reports a wrong argument count
or an unknown field. Use `property: full-write` only for a global that Lua code
assigns: `args` makes the assignment an error. With `full-write`, selene does not
check the fields of a table, and it reports a call of the global itself in a file
that does not assign it. The
[standard library format](https://kampfkarren.github.io/selene/usage/std.html)
lists the other shapes. Keep the `base` line: a file without it drops the Lua
5.1 library and every later shared addition.

Only Lua 5.1 syntax parses. The released selene binary has no Lua 5.2, 5.3, 5.4
or LuaJIT parser, so setting `lua_versions` does not add one. Rewrite `goto`,
`//`, bitwise operators and `<const>` in 5.1 forms.
