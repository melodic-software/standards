import assert from "node:assert/strict";
import test from "node:test";

import { evaluateCantFailTests } from "./lib/cant-fail-scanners.mjs";

function kindsAndNames(path, content) {
  return evaluateCantFailTests([{ path, content }], "error").map((f) => `${f.kind}:${f.name}`);
}

function firstFindingOf(body) {
  const content = `public class FlowTests\n{\n    [Fact]\n    public void Skips()\n    {\n${body}\n    }\n}\n`;
  return evaluateCantFailTests([{ path: "tests/FlowTests.cs", content }], "error")[0];
}

function scanCsharpTests(tests) {
  const methods = Object.entries(tests).map(
    ([name, body]) => `    [Fact]
    public async Task ${name}()
    {
${body}
    }
`,
  );
  const content = `public sealed class FlowTests\n{\n${methods.join("\n")}}\n`;
  return kindsAndNames("tests/FlowTests.cs", content);
}

test("evaluateCantFailTests knows each kind of Shouldly call", () => {
  const calls = [
    "x.ShouldAllBe(n => n > 0)",
    "x.ShouldBe(1)",
    "x.ShouldContain(1)",
    'x.ShouldEndWith("a")',
    "x.ShouldHaveSingleItem()",
    'x.ShouldMatch("a")',
    "x.ShouldSatisfyAllConditions(check)",
    'x.ShouldStartWith("a")',
    "x.ShouldThrow<IOException>()",
    "x.ShouldNotBeNull()",
    "Should.Throw<IOException>(run)",
    "Should.NotThrow(run)",
    "Should.ThrowExactly<IOException>(run)",
    "await Should.ThrowAsync<IOException>(run)",
    "Should.CompleteIn(run, limit)",
    "Should.Satisfy(check)",
    "DynamicShould.Throw<IOException>(run)",
    'DynamicShould.HaveProperty(x, "a")',
  ];
  assert.deepEqual(
    scanCsharpTests(Object.fromEntries(calls.map((call, i) => [`Call${i}`, `        ${call};`]))),
    [],
  );
});

const CSHARP_ASSERT = "Assert.Equal(1, Read());";

const CSHARP_ALWAYS_ASSERTS = {
  JumpsForwardToTheAssertion: `if (cached) { goto verify; }
    Warm();
    verify:
    ${CSHARP_ASSERT}`,
  AfterAnEmptyIf: `if (ready);
    ${CSHARP_ASSERT}`,
  InsideATryWithACatch: `try
    {
        ${CSHARP_ASSERT}
    }
    catch (IOException e)
    {
        Log(e);
    }`,
  RetriesWithABackwardGoto: `retry:
    var r = Run();
    if (r.Transient) { goto retry; }
    ${CSHARP_ASSERT}`,
  RetriesAfterACatchFilter: `try
    {
        Run();
    }
    catch (IOException e) when (e.HResult == 5)
    {
        Log(e);
    }
    ${CSHARP_ASSERT}`,
  ReturnsInsideALambda: `reader.OnGet = () =>
    {
        calls++;
        return stops();
    };
    ${CSHARP_ASSERT}`,
  ReturnsInsideALambdaOnOneBrace: `Run(async token => {
        if (token.Done) return;
        calls++;
    });
    ${CSHARP_ASSERT}`,
  ReturnsInsideADelegate: `Handle(delegate (int n)
    {
        return n;
    });
    ${CSHARP_ASSERT}`,
  ReturnsInsideALocalFunction: `void Handle(int n)
    {
        if (n > 1) return;
        calls++;
    }
    static async Task<List<int>> LoadAsync<T>(T item) where T : class
    {
        return [];
    }
    Run(Handle, LoadAsync);
    ${CSHARP_ASSERT}`,
  ReturnsAnAssertion: `return Assert.ThrowsAsync<IOException>(Read);`,
  ReturnsAfterAsserting: `if (cached)
    {
        Assert.Skip("cached");
        return;
    }
    ${CSHARP_ASSERT}`,
  ContinuesInAnEarlierLoop: `foreach (var item in items)
    {
        if (item.Skip) continue;
        if (item.Last) break;
        Warm(item);
    }
    ${CSHARP_ASSERT}`,
  BraceOnItsOwnLine: `if (Directory.Exists(path))
    {
        Directory.Delete(path);
    }
    ${CSHARP_ASSERT}`,
  NoBraces: `if (cached) Warm();
    if (cached)
        Warm(() => { calls++; });
    else if (warm)
        Cool();
    else
        Heat(new Options { Level = 1 });
    ${CSHARP_ASSERT}`,
  NestedWithoutBraces: `if (cached)
        if (warm) Cool();
        else Heat();
    ${CSHARP_ASSERT}`,
  WrappedCondition: `if (cached
        && Ready("{") && item is { Count: > 0 })
    {
        Warm('{');
    }
    ${CSHARP_ASSERT}`,
  EveryBranchAsserts: `if (cached) {
        ${CSHARP_ASSERT}
    }
    else if (warm) ${CSHARP_ASSERT}
    else
    {
        ${CSHARP_ASSERT}
    }`,
  PreprocessorElse: `#if DEBUG
    Warm();
#else
    ${CSHARP_ASSERT}
#endif`,
  ElseInAComment: `/* Warm it first,
       else it fails. { */
    ${CSHARP_ASSERT}`,
  SourceInARawString: `var source = """
        Warm();
        if (x) return;
        it's {
        """;
    ${CSHARP_ASSERT}`,
  BreaksInASwitchInALoop: `foreach (var item in items)
    {
        switch (item)
        {
            case 1: Warm(); break;
        }
        ${CSHARP_ASSERT}
    }`,
  AfterABodyThatEndsWithAnIf: `if (cached)
    {
        if (warm) Cool();
    }
    ${CSHARP_ASSERT}`,
  InsideATryInASwitch: `switch (mode)
    {
        case Mode.Fast: goto default;
        default:
            try { ${CSHARP_ASSERT} }
            finally { Cool(); }
            break;
    }`,
  JumpsForwardInsideTheLoop: `foreach (var item in items)
    {
        if (item.Skip) { goto next; }
        Warm(item);
        next:
        ${CSHARP_ASSERT}
    }`,
  JumpsForwardAfterAnAssertion: `if (cached)
    {
        ${CSHARP_ASSERT}
        goto end;
    }
    ${CSHARP_ASSERT}
    end:
    Cool();`,
  JumpsForwardAfterTheFirstAssertion: `${CSHARP_ASSERT}
    if (cached) { goto end; }
    Warm();
    end:
    Cool();`,
  JumpsForwardPastNoAssertionAfterAConditionalOne: `if (warm)
    {
        ${CSHARP_ASSERT}
    }
    if (cached) { goto end; }
    Warm();
    end:
    ${CSHARP_ASSERT}`,
  JumpsOutOfTheLoopToTheAssertion: `foreach (var item in items)
    {
        if (item.Stop) { goto done; }
    }
    done:
    ${CSHARP_ASSERT}`,
  JumpsOutOfALoopInsideAnIfToTheAssertion: `if (warm)
    {
        foreach (var item in items)
        {
            if (item.Stop) { goto done; }
        }
    }
    done:
    ${CSHARP_ASSERT}`,
  AssertsInBothBranchesAroundALoopThatJumpsOut: `if (warm)
    {
        ${CSHARP_ASSERT}
        foreach (var item in items)
        {
            if (item.Stop) { goto done; }
        }
    }
    else
    {
        ${CSHARP_ASSERT}
    }
    done:
    Cool();`,
  AssertsBeforeALoopThatJumpsOutAndAfterTheIf: `if (warm)
    {
        ${CSHARP_ASSERT}
        foreach (var item in items)
        {
            if (item.Stop) { goto done; }
        }
    }
    ${CSHARP_ASSERT}
    done:
    Cool();`,
  AssertsInAFinallyAfterAGotoOutOfALoop: `try
    {
        foreach (var item in items)
        {
            if (item.Stop) goto done;
        }
    }
    finally
    {
        ${CSHARP_ASSERT}
    }
    done:
    Cool();`,
  AssertsInAFinallyAfterAReturn: `try
    {
        if (cached) return;
    }
    finally
    {
        ${CSHARP_ASSERT}
    }`,
  AssertsInAFinallyAfterACatchReturns: `try
    {
        Run();
    }
    catch (IOException)
    {
        return;
    }
    finally
    {
        ${CSHARP_ASSERT}
    }`,
  AssertsInAFinallyAfterABreak: `while (true)
    {
        try
        {
            if (done) break;
            Run();
        }
        finally
        {
            ${CSHARP_ASSERT}
        }
    }`,
  AssertsInAFinallyAfterAContinue: `foreach (var item in items)
    {
        try
        {
            if (item.Skip) continue;
            Run(item);
        }
        finally
        {
            ${CSHARP_ASSERT}
        }
    }
    ${CSHARP_ASSERT}`,
  AssertsInAnOuterFinallyAfterANestedReturn: `try
    {
        try
        {
            if (cached) return;
        }
        finally
        {
            Cool();
        }
    }
    finally
    {
        ${CSHARP_ASSERT}
    }`,
  AssertsAfterAnUnbracedTryWithAnAssertingFinally: `if (warm) try { Run(); } finally { ${CSHARP_ASSERT} }
    ${CSHARP_ASSERT}`,
  AssertsInAnOuterFinallyThatANestedFinallyMakesAssert: `try
    {
        if (cached) return;
    }
    finally
    {
        while (true)
        {
            try
            {
                if (done) break;
                Run();
            }
            finally
            {
                ${CSHARP_ASSERT}
            }
        }
    }`,
  AssertsInAnOuterFinallyThatTwoNestedFinallyBlocksMakeAssert: `try
    {
        if (cached) return;
    }
    finally
    {
        while (true)
        {
            try
            {
                if (done) break;
                Run();
            }
            finally
            {
                while (true)
                {
                    try
                    {
                        if (stop) break;
                        Run();
                    }
                    finally
                    {
                        ${CSHARP_ASSERT}
                    }
                }
            }
        }
    }`,
  AssertsInAFinallyAfterAFilteredCatchReturns: `try
    {
        Run();
    }
    catch (IOException error) when (error.HResult == 1)
    {
        return;
    }
    finally
    {
        ${CSHARP_ASSERT}
    }`,
  AssertsInAFinallyOfATryInsideACatch: `try
    {
        Run();
    }
    catch (IOException)
    {
        try
        {
            if (cached) return;
        }
        finally
        {
            ${CSHARP_ASSERT}
        }
    }
    ${CSHARP_ASSERT}`,
  AssertsInAFinallyOfATryInsideAFinally: `try
    {
        if (cached) return;
    }
    finally
    {
        try
        {
            Cool();
        }
        finally
        {
            ${CSHARP_ASSERT}
        }
    }`,
  AssertsInAnUnbracedTryAndItsElse: `if (warm) try { Run(); } finally { ${CSHARP_ASSERT} }
    else { ${CSHARP_ASSERT} }`,
  AssertsInAnIfAndAnUnbracedTryInItsElse: `if (warm) { ${CSHARP_ASSERT} }
    else try { Run(); } finally { ${CSHARP_ASSERT} }`,
};

const CSHARP_MAY_NOT_ASSERT = {
  OnlyInsideACatchAfterAnIf: `if (!Directory.Exists(dir))
    {
        Directory.CreateDirectory(dir);
    }
    try
    {
        Run(dir);
    }
    catch (IOException e)
    {
        ${CSHARP_ASSERT}
    }`,
  OnlyInsideABareCatch: `try { Run(); }
    catch
    {
        ${CSHARP_ASSERT}
    }`,
  OnlyInsideAFilteredCatch: `try { Run(); }
    catch (IOException e) when (e.HResult > 0) { ${CSHARP_ASSERT} }`,
  OnlyInsideAnElseAfterAnEmptyIf: `if (ready); else { ${CSHARP_ASSERT} }`,
  ReturnsAfterAnAssertionInAnEarlierIf: `if (cached)
    {
        Assert.True(Warm());
    }
    if (!Ready())
    {
        return;
    }
    ${CSHARP_ASSERT}`,
  OnlyInsideAnIfAfterUnchecked: `unchecked
    {
        hash *= 31;
    }
    if (cached)
    {
        ${CSHARP_ASSERT}
    }`,
  OnlyInsideAnIf: `if (cached)
    {
        ${CSHARP_ASSERT}
    }`,
  OnlyInsideAnIfWithoutBraces: `if (cached)
        ${CSHARP_ASSERT}`,
  OnlyInsideAnElse: `if (cached)
    {
        Warm();
    }
    else
    {
        ${CSHARP_ASSERT}
    }`,
  OnlyInsideAnElseOnTheSameLine: `if (cached) Warm(); else
        ${CSHARP_ASSERT}`,
  OnlyInTheLastBranch: `if (cached) Warm();
    else if (warm) Cool();
    else ${CSHARP_ASSERT}`,
  OnlyInTheFirstTwoBranches: `if (cached) ${CSHARP_ASSERT}
    else if (warm) ${CSHARP_ASSERT}`,
  OnlyInsideANestedIf: `if (cached)
    {
        if (warm)
        {
            Warm();
        }
        ${CSHARP_ASSERT}
    }`,
  OnlyInsideASecondIfOnTheLine: `if (cached) Warm(); if (ready)
        ${CSHARP_ASSERT}`,
  OnlyInsideAPatternMatch: `if (item is { Ready: true })
    {
        ${CSHARP_ASSERT}
    }`,
  OnlyInsideAnIfAfterOtherBlocks: `#region Setup
    using (Open())
    {
        Warm();
    }
    try { Warm(); }
    catch (IOException e) when (e.HResult > 0) { Cool(); }
    finally { Cool(); }
    if (cached)
    {
        ${CSHARP_ASSERT}
    }
    #endregion`,
  OnlyInsideAnIfAfterARegion: `#region Setup
    if (cached)
    {
        ${CSHARP_ASSERT}
    }
    #endregion`,
  OnlyInsideAnIfAfterAUsingBlock: `using (Open())
    {
        Warm();
    }
    if (cached) ${CSHARP_ASSERT}`,
  OnlyInsideAnIfInACase: `switch (mode)
    {
        case Mode.Fast:
            if (cached)
            {
                ${CSHARP_ASSERT}
            }
            break;
    }`,
  AfterABraceInAString: `if (cached)
    {
        Warm("}", '}');
        ${CSHARP_ASSERT}
    }`,
  AfterABraceInAVerbatimString: `if (cached)
    {
        var json = @"{ ""a"": 1
        }";
        ${CSHARP_ASSERT}
    }`,
  AfterSemicolonsInComments: `if (cached) /* one;
        two; */ // three;
    {
        ${CSHARP_ASSERT}
    }`,
  ReturnsOnOneLine: `if (!Ready()) return;
    ${CSHARP_ASSERT}`,
  ReturnsInBracesOnOneLine: `if (!Ready())
    { return; }
    ${CSHARP_ASSERT}`,
  ReturnsAfterAnotherStatement: `if (!Ready())
    {
        Log("skip"); return;
    }
    ${CSHARP_ASSERT}`,
  ReturnsAfterAWrappedCondition: `if (!Ready()
        || cached) return;
    ${CSHARP_ASSERT}`,
  ReturnsAfterALambdaInTheCondition: `if (items.Any(n =>
        n > 1))
    {
        return;
    }
    ${CSHARP_ASSERT}`,
  ReturnsAfterADelegateOnTheLine: `if (!Ready()) { Run(delegate { calls++; });
        return;
    }
    ${CSHARP_ASSERT}`,
  ReturnsInsideAnElseIf: `if (cached) Warm();
    else if (!Ready()) return;
    ${CSHARP_ASSERT}`,
  ReturnsInsideALoop: `foreach (int n in items)
    {
        return;
    }
    ${CSHARP_ASSERT}`,
  ReturnsAfterALambda: `Run(() =>
    {
        calls++;
    });
    return;
    ${CSHARP_ASSERT}`,
  ReturnsInTheAssertingLambda: `await RunAsync(async () =>
    {
        if (!Ready()) return;
        ${CSHARP_ASSERT}
    });`,
  ContinuesInTheAssertingLoop: `foreach (var item in items)
    {
        if (item.Skip) continue;
        ${CSHARP_ASSERT}
    }`,
  ContinuesInTheAssertingForLoop: `for (int i = 0; i < 3; i++)
    {
        if (i == 1) continue;
        ${CSHARP_ASSERT}
    }`,
  BreaksInTheAssertingLoop: `do
    {
        if (Done()) { break; }
        ${CSHARP_ASSERT}
    } while (true);`,
  JumpsOverTheAssertion: `if (cached) goto end;
    ${CSHARP_ASSERT}
    end:
    Cool();`,
  AssertsOnlyInTheElseOfAnEmptyIf: `if (ready);
    else
    {
        ${CSHARP_ASSERT}
    }`,
  JumpsOverTheAssertionFromABlock: `if (cached) { goto end; }
    ${CSHARP_ASSERT}
    end:
    Cool();`,
  JumpsForwardOverTheAssertionInTheLoop: `foreach (var item in items)
    {
        if (item.Skip) { goto next; }
        ${CSHARP_ASSERT}
        next:
        Cool(item);
    }`,
  JumpsOverTheOnlyAssertionThatAlwaysRuns: `if (warm)
    {
        ${CSHARP_ASSERT}
    }
    if (cached) { goto end; }
    ${CSHARP_ASSERT}
    end:
    Cool();`,
  JumpsOutOfTheLoopPastTheAssertion: `foreach (var item in items)
    {
        if (item.Stop) { goto done; }
    }
    ${CSHARP_ASSERT}
    done:
    Cool();`,
  JumpsOutOfBothLoopsPastTheAssertion: `foreach (var row in rows)
    {
        foreach (var item in row)
        {
            if (item.Stop) { goto done; }
        }
    }
    ${CSHARP_ASSERT}
    done:
    Cool();`,
  JumpsOutOfALoopInsideAnIfPastTheAssertion: `if (warm)
    {
        foreach (var item in items)
        {
            if (item.Stop) { goto done; }
        }
    }
    ${CSHARP_ASSERT}
    done:
    Cool();`,
  JumpsOutOfALoopInsideATryPastTheAssertion: `try
    {
        foreach (var item in items)
        {
            if (item.Stop) { goto done; }
        }
    }
    finally
    {
        Cool();
    }
    ${CSHARP_ASSERT}
    done:
    Cool();`,
  JumpsFromATryPastTheAssertion: `try
    {
        if (cached) goto done;
    }
    finally
    {
        Cool();
    }
    ${CSHARP_ASSERT}
    done:
    Cool();`,
  ReturnsFromATryBeforeTheAssertion: `try
    {
        if (cached) return;
    }
    finally
    {
        Cool();
    }
    ${CSHARP_ASSERT}`,
  ReturnsBeforeAnUnbracedTryWithAnAssertingFinally: `try
    {
        if (cached) return;
    }
    finally
    {
        Cool();
    }
    if (warm) try { Run(); } finally { ${CSHARP_ASSERT} }`,
  AssertsOnlyInTheFinallyOfAnUnbracedTry: `if (warm) try { Run(); } finally { ${CSHARP_ASSERT} }`,
  ReturnsPastAConditionalAssertionInAFinally: `try
    {
        if (cached) return;
    }
    finally
    {
        if (warm) { ${CSHARP_ASSERT} }
    }
    ${CSHARP_ASSERT}`,
  ReturnsPastAFinallyThatJumpsOverItsAssertion: `try
    {
        if (cached) return;
    }
    finally
    {
        if (warm) goto skip;
        ${CSHARP_ASSERT}
        skip:
        Cool();
    }
    ${CSHARP_ASSERT}`,
  AssertsOnlyInTheElseOfAnUnbracedTry: `if (warm) try { Run(); } finally { Cool(); }
    else { ${CSHARP_ASSERT} }`,
  AssertsInAnIfButNotTheUnbracedTryInItsElse: `if (warm) { ${CSHARP_ASSERT} }
    else try { Run(); } finally { Cool(); }`,
};

test("evaluateCantFailTests accepts C# assertions that always run", () => {
  assert.deepEqual(scanCsharpTests(CSHARP_ALWAYS_ASSERTS), []);
});

test("evaluateCantFailTests reports C# assertions that may not run", () => {
  assert.deepEqual(
    scanCsharpTests(CSHARP_MAY_NOT_ASSERT),
    Object.keys(CSHARP_MAY_NOT_ASSERT).map((name) => `conditional-assertion:${name}`),
  );
});

test("evaluateCantFailTests points at the C# line that returns early", () => {
  const finding = firstFindingOf(`        if (!Ready()) return;
        ${CSHARP_ASSERT}`);
  assert.equal(finding?.line, 6);
  assert.match(finding?.message ?? "", /can return early/u);
});

test("evaluateCantFailTests counts Shouldly calls as C# assertions", () => {
  const content = [
    "public sealed class StatusTests",
    "{",
    "    [Fact]",
    "    public async Task PageIsServed()",
    "    {",
    "        string html = await client.GetStringAsync(uri);",
    '        html.ShouldContain ("dashboard");',
    "    }",
    "",
    '    [InlineData("a", 1)]',
    "    [Theory]",
    "    public void ReadsTheCount(string key, int expected)",
    "    {",
    "        Read(key)",
    "            .ShouldBe(expected);",
    "    }",
    "",
    "    [Fact]",
    "    public void ReturnsTheDerivedType()",
    "    {",
    "        Read().ShouldBeOfType<Derived>();",
    "    }",
    "",
    "    [Fact]",
    "    public async Task RefusesACancelledRead()",
    "    {",
    "        await Should.ThrowAsync<OperationCanceledException>(() => Read(token));",
    "    }",
    "",
    "    [Fact]",
    "    public void AcceptsAnEmptyRead()",
    "    {",
    '        Should.NotThrow(() => Read(""));',
    "    }",
    "",
    "    [Fact]",
    "    public void RefusesAMissingFile()",
    "    {",
    "        Should.Throw<IOException>(() => Read(missing));",
    "    }",
    "",
    "    [Fact]",
    "    public async Task AcceptsALateRead()",
    "    {",
    "        await Should.NotThrowAsync(() => ReadAsync(late));",
    "    }",
    "",
    "    [Fact]",
    "    public void FinishesInTime()",
    "    {",
    "        Should.CompleteIn(() => Read(), limit);",
    "    }",
    "",
    "    [Fact]",
    "    public void HasTheDynamicProperty()",
    "    {",
    '        DynamicShould.HaveProperty(Read(), "Name");',
    "    }",
    "",
    "    [Fact]",
    "    public void ReadsAValidStatus()",
    "    {",
    "        Read().ShouldBe_Valid();",
    "    }",
    "",
    "    [Fact]",
    "    public void OnlyNamesTheWord()",
    "    {",
    "        // the value should be read once, see Should.Throw",
    "        bool shouldBeTrue = options.ShouldValidate;",
    "        bool fewer = options.ShouldLog < 3;",
    '        Log("ShouldBe", Should.Never);',
    "    }",
    "",
    "    [Fact]",
    "    public void OnlyCallsAPredicate()",
    "    {",
    "        policy.ShouldRetry(3);",
    "    }",
    "",
    "    [Fact]",
    "    public void ReturnsBeforeItsAssertion()",
    "    {",
    "        if (env.ShouldSkip()) {",
    "            return;",
    "        }",
    "        Read().ShouldBe(1);",
    "    }",
    "",
    "    [Fact]",
    "    public void AssertsNothing()",
    "    {",
    "        Read();",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(kindsAndNames("tests/StatusTests.cs", content), [
    "zero-assertion:OnlyNamesTheWord",
    "zero-assertion:OnlyCallsAPredicate",
    "conditional-assertion:ReturnsBeforeItsAssertion",
    "zero-assertion:AssertsNothing",
  ]);
});

test("evaluateCantFailTests reports a C# goto to the next item like a continue", () => {
  const finding = firstFindingOf(`        foreach (var item in items)
        {
            if (item.Skip) { goto next; }
            ${CSHARP_ASSERT}
            next:
            Cool(item);
        }`);
  assert.equal(finding?.line, 4);
  assert.match(finding?.message ?? "", /only executes assertions inside conditional branches/u);
});

test("evaluateCantFailTests ignores C# assertions inside comments and strings while honoring exemptions", () => {
  const content = [
    "public sealed class MaskedAssertionTests",
    "{",
    "    [Fact]",
    "    public void CommentedOutAssertion()",
    "    {",
    "        var result = Run();",
    "        // Assert.True(result);",
    "    }",
    "",
    "    [Fact]",
    "    public void BlockCommentedAssertion()",
    "    {",
    "        var result = Run();",
    "        /*",
    "        Assert.True(result);",
    "        */",
    "    }",
    "",
    "    [Fact]",
    "    public void StringLiteralAssertion()",
    "    {",
    '        var sample = "Assert.True(result);";',
    "        Log(sample);",
    "    }",
    "",
    "    [Fact]",
    "    public void ExemptSmokeTest()",
    "    {",
    "        // cant-fail-ok: intentional smoke test",
    "        Run();",
    "    }",
    "}",
  ].join("\n");
  assert.deepEqual(kindsAndNames("tests/MaskedAssertionTests.cs", content), [
    "zero-assertion:CommentedOutAssertion",
    "zero-assertion:BlockCommentedAssertion",
    "zero-assertion:StringLiteralAssertion",
  ]);
});

test("reports unconditional xUnit Skip attributes while permitting SkipUnless and SkipWhen", () => {
  const content = [
    "public sealed class SkipTests",
    "{",
    '    [Fact(Skip = "broken")]',
    "    public void UnconditionalFact()",
    "    {",
    "        Assert.Equal(1, Read());",
    "    }",
    "",
    '    [Theory(Skip = "broken")]',
    "    public void UnconditionalTheory(int value)",
    "    {",
    "        Assert.Equal(value, Read());",
    "    }",
    "",
    '    [Fact(SkipUnless = nameof(OnWindows), Skip = "Windows only")]',
    "    public void ConditionalSkipUnless()",
    "    {",
    "        Assert.Equal(1, Read());",
    "    }",
    "",
    "    [Theory(",
    "        SkipWhen = nameof(IsCi),",
    '        Skip = "Local only"',
    "    )]",
    "    public void ConditionalSkipWhen(int value)",
    "    {",
    "        Assert.Equal(value, Read());",
    "    }",
    "",
    '    // [Fact(Skip = "commented")]',
    "}",
  ].join("\n");
  assert.deepEqual(kindsAndNames("tests/SkipTests.cs", content), [
    "unconditional-skip:unconditional-skip",
    "unconditional-skip:unconditional-skip",
  ]);
});
