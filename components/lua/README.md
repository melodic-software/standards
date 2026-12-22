# Lua

Formatting and static analysis for Lua 5.1 with
[StyLua](https://github.com/JohnnyMorganz/StyLua) and
[selene](https://github.com/Kampfkarren/selene). StyLua owns layout; selene owns
correctness.

- [`stylua.toml`](stylua.toml): the format.
- [`selene.toml`](selene.toml): the lints.
- [`standards-lua.yml`](standards-lua.yml): the globals every repository may use.
- [`selene-std.yml`](selene-std.yml): the default for a repository that adds no
  globals. It only names `standards-lua` as its base.

These files are read at run time and are not synced. The `ci-workflows`
repository's `pr-run-checks-lua.yml` owns execution and the tool version pins.
Its admitted inputs are in the
[runner policy](../runner-policy/policy.json).

One StyLua pass does not always settle: a second pass can still rewrite a nested
call. After reformatting, repeat it until `stylua --check` passes.

## Lint choices

Lints keep selene's defaults, with one exception. `multiple_statements` is off
because it reports the one-line `if` blocks and functions that
`collapse_simple_statement` makes StyLua write. StyLua already splits statements
that share a line any other way.

`global_usage` stays on. Reading `_G.Name` hides the name from
`undefined_variable`, so a misspelling passes. Declare the global and read it as
`Name`. Where the name is only known at run time, keep one accessor and put the
reason on the directive's line:

```lua
local function host_global(name)
  -- selene: allow(global_usage) the host names these frames at run time
  return _G[name]
end
```

## Defaults, extensions and overrides

| Mode | What the repository commits | Result |
| --- | --- | --- |
| Default | nothing | these files alone |
| Extension | root `selene-std.yml` with `base: standards-lua` and its own `globals` | the shared globals plus its own |
| Override | not supported | the readers pass `--config-path` and `--config`, so a local `stylua.toml`, `.editorconfig` or `selene.toml` has no effect |

A repository whose host adds globals declares each one with its real shape:

```yaml
base: standards-lua
globals:
  HostFrame.Show:
    args: []
```

selene then accepts `HostFrame.Show()` and still reports a wrong argument count
or an unknown field. The
[standard library format](https://kampfkarren.github.io/selene/usage/std.html)
lists the other shapes. Keep the `base` line: a file without it drops the Lua
5.1 library and every later shared addition.

Only Lua 5.1 syntax parses. The released selene binary has no Lua 5.2, 5.3, 5.4
or LuaJIT parser, so setting `lua_versions` does not add one. Rewrite `goto`,
`//`, bitwise operators and `<const>` in 5.1 forms.
