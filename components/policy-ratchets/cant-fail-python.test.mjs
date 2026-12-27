import assert from "node:assert/strict";
import test from "node:test";

import { collectPythonHelperNames, readPythonLayout } from "./lib/cant-fail-python.mjs";
import { evaluateCantFailTests } from "./lib/cant-fail-scanners.mjs";
import { assertLinearGrowth } from "./linear-growth.mjs";

function scanPythonTest(source) {
  return evaluateCantFailTests([{ path: "tests/test_layout.py", content: source }], "error").map(
    (f) => `${f.kind}:${f.name}:${f.line}`,
  );
}

test("evaluateCantFailTests reads the body after a wrapped Python signature", () => {
  const content = [
    "def _check_pin(",
    "    value: int,",
    ") -> None:",
    "    assert value == 3",
    "",
    "class WrappedTests(unittest.TestCase):",
    "    def test_wrapped_asserts(",
    "        self,",
    "    ) -> None:",
    "        self.assertEqual(add(1, 2), 3)",
    "",
    "    def test_wrapped_default_with_brackets(",
    '        self, sep=")", pair=(1, 2),  # ) not the end',
    "    ) -> None:",
    "        self.assertEqual(add(*pair), 3)",
    "",
    "    def test_calls_wrapped_helper(self) -> None:",
    "        _check_pin(add(1, 2))",
    "",
    "    def test_wrapped_empty(",
    "        self,",
    "    ) -> None:",
    "        add(1, 2)",
    "",
    "    def test_wrapped_exempt(",
    "        self,  # cant-fail-ok: smoke run",
    "    ) -> None:",
    "        add(1, 2)",
    "",
    "    def test_wrapped_exempt_on_the_closing_line(",
    "        self,",
    "    ) -> None:  # cant-fail-ok: smoke run",
    "        add(1, 2)",
    "",
    "    def test_wrapped_inert(",
    "        self,",
    "    ) -> None:",
    "        assert total == total",
  ].join("\n");
  assert.deepEqual(scanPythonTest(content), [
    "zero-assertion:test_wrapped_empty:20",
    "inert-assertion:test_wrapped_inert:38",
  ]);
});

test("evaluateCantFailTests reads past a multi-line string with dedented text", () => {
  assert.deepEqual(
    scanPythonTest(
      [
        "class StringTests(unittest.TestCase):",
        "    def test_asserts_after_dedented_text(self):",
        '        text = f"""## Heading',
        "",
        "> don't stop here",
        '"""',
        "        self.assertIn(b'blockquote', run(text))",
        "",
        "    def test_single_quoted_block(self):",
        "        text = '''",
        'one """ two',
        "'''",
        "        self.assertTrue(run(text))",
        "",
        "    def test_quoted_comment_marker(self):",
        '        text = "# not a comment"  # """ not a string',
        "        self.assertTrue(run(text))",
        "",
        "    def test_assertion_only_in_the_text(self):",
        '        run("""',
        "def test_inner():",
        "        assert 1 == 2",
        '""")',
        "",
        "    def test_empty_after_text(self):",
        "        run()",
      ].join("\n"),
    ),
    [
      "zero-assertion:test_assertion_only_in_the_text:19",
      "zero-assertion:test_empty_after_text:25",
    ],
  );
  assert.deepEqual(
    scanPythonTest(
      ["def test_unclosed():", '    run("""', "", "def test_still_read():", "    run()"].join("\n"),
    ),
    ["zero-assertion:test_unclosed:1", "zero-assertion:test_still_read:4"],
  );
});

test("evaluateCantFailTests keeps a Python string from hiding a later test", () => {
  const continuedString = `def test_continued():
    x = 'a \\
    """ b'
    assert run() == x

def test_empty():
    run()

def test_continued_again():
    y = 'a \\
    """ b'
    assert run() == y
`;
  assert.deepEqual(scanPythonTest(continuedString), ["zero-assertion:test_empty:6"]);

  const multiLineDefault = `def test_default(x="""
a
"""):
    run()

def test_empty():
    run()

def test_asserts():
    s = """
    :)
    """
    assert run(s) == 3
`;
  assert.deepEqual(scanPythonTest(multiLineDefault), [
    "zero-assertion:test_default:1",
    "zero-assertion:test_empty:6",
  ]);

  const defInString = `GOOD = """
def test_inner():
    assert x == 1"""

def test_empty():
    run(GOOD)

BAD = """
def test_other():
    pass"""
`;
  assert.deepEqual(scanPythonTest(defInString), [
    "zero-assertion:test_empty:5",
    "zero-assertion:test_other:9",
  ]);

  const quotedQuotes = `def test_quoted():
    assert run("'''")

def test_empty():
    run()

def test_block():
    assert run('''
x
''')
`;
  assert.deepEqual(scanPythonTest(quotedQuotes), ["zero-assertion:test_empty:4"]);
});

test("evaluateCantFailTests reads Python it can't balance by indent alone", () => {
  const escapedQuote = String.raw`def test_escaped(
    x,
):
    assert run('it\'s (') == x
`;
  assert.deepEqual(scanPythonTest(escapedQuote), []);

  const joinedString = String.raw`def test_joined(
    x,
):
    assert run('a \
b') == x
`;
  assert.deepEqual(scanPythonTest(joinedString), []);

  for (const open of ["'a", '"""a']) {
    const openQuote = `def test_open():
    x = ${open}

def test_empty():
    run()  # it's
`;
    assert.deepEqual(scanPythonTest(openQuote), [
      "zero-assertion:test_open:1",
      "zero-assertion:test_empty:4",
    ]);
  }

  const openBracket = `def test_open():
    run(

def test_asserts():
    assert run() == 1
`;
  assert.deepEqual(scanPythonTest(openBracket), ["zero-assertion:test_open:1"]);

  const hiddenBrackets = `def test_open():
    run(f"{"("}")

def test_asserts():
    assert run() == 1

def test_close():
    run(f"{")"}")
`;
  assert.deepEqual(scanPythonTest(hiddenBrackets), [
    "zero-assertion:test_open:1",
    "zero-assertion:test_close:7",
  ]);

  const openToTheEnd = `def test_open():
    run(f"{"("}")

assert VERSION == 1
`;
  assert.deepEqual(scanPythonTest(openToTheEnd), ["zero-assertion:test_open:1"]);

  const reusedQuotes = `def test_first():
    run(f"{"it's ("}")

def test_second():
    assert run(f"{"it's )"}") == 1
`;
  assert.deepEqual(scanPythonTest(reusedQuotes), ["zero-assertion:test_first:1"]);
});

test("evaluateCantFailTests reads dedented Python continuation lines", () => {
  const asserting = `def test_string_at_column_zero():
    text = (
"""a
""")
    assert run(text) == 2

def test_dedented_list():
    y = [
1, 2,
]
    assert run(y)

def test_assertion_after_closing_quotes():
    run("""
x
""", check=lambda o: self.assertEqual(o, "b"))

def test_indented_embedded_source():
    run("""
# a comment at column zero
    assert y
    """)
`;
  assert.deepEqual(scanPythonTest(asserting), []);

  const onlyInsideAnIf = `def test_dedented_text():
    if ready():
        text = run("""
x
""")
        assert text == 1

def test_dedented_list():
    if ready():
        y = [
1,
]
        assert run(y)

def test_text_at_the_same_indent():
    if ready():
        text = run("""
    x
    """)
        assert text == 1
`;
  assert.deepEqual(scanPythonTest(onlyInsideAnIf), [
    "conditional-assertion:test_dedented_text:1",
    "conditional-assertion:test_dedented_list:8",
    "conditional-assertion:test_text_at_the_same_indent:15",
  ]);

  const assertionsInText = `def check(value):
    assert value

def test_helper_call_in_a_default(
    value=check(1),
):
    run(value)

def test_text_only():
    a = """
x
"""
    run("""
    assert y
    """)

def test_inert_text():
    assert run("""
x
""") == 3
    check("""
    assert True
    """)
`;
  assert.deepEqual(scanPythonTest(assertionsInText), [
    "zero-assertion:test_helper_call_in_a_default:4",
    "zero-assertion:test_text_only:9",
  ]);
});

test("evaluateCantFailTests keeps a string a reader can't close from hiding a later test", () => {
  const source = `def test_a():
    x = f"{"'''"}"
    assert x

def test_b():
    run()

# '''
`;
  assert.deepEqual(scanPythonTest(source), ["zero-assertion:test_b:5"]);
});

test("evaluateCantFailTests tracks an if on a line inside brackets", () => {
  const source = `def test_c():
    s = f"{"("}"
    if flag:
        assert s
    t = f"{")"}"
`;
  assert.deepEqual(scanPythonTest(source), ["conditional-assertion:test_c:1"]);
});

test("evaluateCantFailTests ignores strings on the line that closes dedented text", () => {
  const source = `def test_e():
    run("""
x
""", "assert")

def test_f():
    assert run() == 1

def test_g():
    run("""
x
""", y)  # assert
`;
  assert.deepEqual(scanPythonTest(source), ["zero-assertion:test_e:1", "zero-assertion:test_g:9"]);
});

test("evaluateCantFailTests reads f-string braces and fields that span lines", () => {
  const source = `def test_braces():
    assert f"{{" == "{"

def test_field_spans_lines():
    text = f"{(
        1)}"
    assert text

def test_backslash_before_braces():
    assert re.match(
        rf'\\{{"{key}"', text
    )
    assert f"\\{x}" == "\\\\1"

def test_dict_in_a_field():
    text = f"{ {1: 2}[1] + len("(") }"
    assert text

def test_wrapped(
    x,
):
    assert x
`;
  assert.deepEqual(scanPythonTest(source), []);
  for (const prefix of ["rf", "Fr", "t", "rt"]) {
    const reused = `def test_reused_quotes():
    x = ${prefix}"{"'''"}"
    assert x

def test_wrapped(
    x,
):
    run(x)

# '''
`;
    assert.deepEqual(scanPythonTest(reused), ["zero-assertion:test_wrapped:5"], prefix);
  }
});

test("evaluateCantFailTests keeps an if open past a filter inside brackets", () => {
  const source = `def test_h():
    if flag:
        rows = [r for r in rs
                if r[1:]]
        assert rows
`;
  assert.deepEqual(scanPythonTest(source), ["conditional-assertion:test_h:1"]);
});

test("evaluateCantFailTests keeps a # in a format spec out of the code", () => {
  const source = `def test_a(n):
    v = f"""{n:#x}""" + str(
    )
    d = {}
    assert v
def test_hidden():
    pass
def test_hidden2(x):
    if x:
        assert x
# """
`;
  assert.deepEqual(scanPythonTest(source), [
    "zero-assertion:test_hidden:6",
    "conditional-assertion:test_hidden2:8",
  ]);
});

test("evaluateCantFailTests keeps an exemption on a line past a dedent", () => {
  const source = `def test_smoke():
    run("""
text
""")  # cant-fail-ok: smoke run
`;
  assert.deepEqual(scanPythonTest(source), []);
});

test("evaluateCantFailTests opens a field at a double brace in a format spec", () => {
  const source = `def test_a(x):
    assert f"{x:{{'x" """'}}}"

def test_hidden():
    pass
# """
`;
  assert.deepEqual(scanPythonTest(source), ["zero-assertion:test_hidden:4"]);
});

test("evaluateCantFailTests takes no exemption from text past a dedent", () => {
  const source = `def test_smoke():
    run("""
cant-fail-ok: smoke run
""")
`;
  assert.deepEqual(scanPythonTest(source), ["zero-assertion:test_smoke:1"]);
});

test("evaluateCantFailTests reads a field past a dedent as code", () => {
  const source = `def test_field(self):
    run(f"""
text {self.assertTrue(ok)}
""")

def test_marked():
    run(f"""
text {x  # cant-fail-ok: smoke run
}
""")
`;
  assert.deepEqual(scanPythonTest(source), []);
});

test("evaluateCantFailTests reads an f-string format spec as text", () => {
  const source = `def test_spec():
    assert f"{n:#x}" == "0x1"
    assert f"{n!r:>{width}}" and f"{n:{'#'}^9}"
    assert f"{n:%H:%M}" != f"{n:)}" != f"{n:'>9}"

def test_wrapped(
    x,
):
    assert x
`;
  assert.deepEqual(scanPythonTest(source), []);
});

test("collectPythonHelperNames reads code assertions and ignores string fixtures", () => {
  const source = `def wrapped_default(
    x="assert",
):
    pass

def text_past_a_dedent():
    run("""
x
""", """
assert y
""")

def list_past_a_dedent():
    x = [
1,
]
    assert x

def past_a_comment():
    x = 1
# note
    assert x

s = """
def in_a_string():
    assert z
"""
`;
  const layout = readPythonLayout(source.split("\n"));
  const helpers = collectPythonHelperNames(layout, /\bassert\b/u);
  const asserting = [
    "wrapped_default",
    "text_past_a_dedent",
    "list_past_a_dedent",
    "past_a_comment",
    "in_a_string",
  ].filter((name) => helpers?.test(`${name}(`));
  assert.deepEqual(asserting, ["list_past_a_dedent", "past_a_comment"]);
});

test("evaluateCantFailTests reads nested helpers with a string that runs to the end in linear time", () => {
  const scan = (content) =>
    evaluateCantFailTests([{ path: "tests/test_big.py", content }], "error");
  const contentOfSize = (blankLines) => {
    const depth = blankLines / 250;
    const defs = Array.from({ length: depth }, (_, k) => `${" ".repeat(k)}def h():`);
    const code = [...defs, `${" ".repeat(depth)}s = """`, "x"].join("\n");
    return `${code}${"\n".repeat(blankLines)}"""\n#`.padEnd(2 * blankLines, "#");
  };
  assertLinearGrowth("nested helpers", {
    scanner: evaluateCantFailTests,
    scan,
    contentOfSize,
    size: 100_000,
  });
});

test("evaluateCantFailTests reads f-string fields across many lines in linear time", () => {
  const field = `x{ {1: "("}[1] + f"{"'''"}" } # (\n`;
  const files = (content) => [{ path: "tests/test_fields.py", content }];
  const scan = (content) => assert.deepEqual(evaluateCantFailTests(files(content), "error"), []);
  const contentOfSize = (fields) =>
    `def test_fields():\n    run(f"""\n${field.repeat(fields)}""")\n    assert run\n`;
  assertLinearGrowth("f-string fields", {
    scanner: evaluateCantFailTests,
    scan,
    contentOfSize,
    size: 20_000,
  });
});

test("collectPythonHelperNames reads a file of reopened strings in linear time", () => {
  const lines = [];
  for (let n = 0; n < 2_000; n += 1) {
    lines.push("def a():", ' """#"""', ' """');
  }
  lines.push(' """');
  let reads = 0;
  const counted = new Proxy(lines, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/u.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  collectPythonHelperNames(readPythonLayout(counted), /\bassert\b/u);
  assert.ok(reads <= 6 * lines.length, `${String(reads)} line reads`);
});

test("evaluateCantFailTests reads a return in a nested def as the def's own", () => {
  const source = [
    "def test_reads():",
    "    def pr(state):",
    '        return {"state": state}',
    "",
    "    async def fetch():",
    "# a comment at column 0 leaves the def open",
    "        return 1",
    "",
    '    assert pr("x")',
    "",
    "def test_returns():",
    "    def pr(state):",
    "        return state",
    "    if not ready():",
    "        return",
    '    assert pr("x")',
    "",
    "def test_feeds():",
    "    def pr(state):",
    "        return state",
    "        \f    return",
    '    assert pr("x")',
    "",
    "def test_carried():",
    "    def pr(state):",
    "        value = call(",
    "x)",
    "        return value",
    '    assert pr("x")',
    "",
    "def test_def_in_def():",
    "    def outer():",
    "        def inner():",
    "            return 1",
    "",
    "        return inner()",
    "    assert outer()",
  ].join("\n");
  assert.deepEqual(scanPythonTest(source), [
    "conditional-assertion:test_returns:15",
    "conditional-assertion:test_feeds:21",
  ]);
});

test("reports unconditional Python skip decorators while permitting conditional skipif/skipIf/skipUnless", () => {
  const source = [
    "import pytest",
    "import sys",
    "import unittest",
    "",
    '@pytest.mark.skip(reason="broken")',
    "def test_unconditional_pytest():",
    "    assert run() == 1",
    "",
    "@pytest.mark.skip",
    "def test_bare_pytest():",
    "    assert run() == 1",
    "",
    '@unittest.skip("broken")',
    "def test_unconditional_unittest():",
    "    assert run() == 1",
    "",
    '@pytest.mark.skipif(sys.platform == "win32", reason="POSIX only")',
    "def test_conditional_pytest():",
    "    assert run() == 1",
    "",
    '@unittest.skipIf(sys.platform == "win32", "POSIX only")',
    "def test_conditional_unittest_if():",
    "    assert run() == 1",
    "",
    '@unittest.skipUnless(sys.platform == "linux", "Linux only")',
    "def test_conditional_unittest_unless():",
    "    assert run() == 1",
    "",
    "def test_skip_inside_docstring():",
    '    text = """',
    "@pytest.mark.skip",
    '"""',
    "    assert text != ''",
  ].join("\n");
  assert.deepEqual(scanPythonTest(source), [
    "unconditional-skip:unconditional-skip:5",
    "unconditional-skip:unconditional-skip:9",
    "unconditional-skip:unconditional-skip:13",
  ]);
});
