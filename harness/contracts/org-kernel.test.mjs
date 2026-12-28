import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  checkOrgKernelContract,
  renderOrgKernel,
  renderOrgKernelReanchor,
  scanRepoContracts,
} from "./check-repo-contracts.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const KERNEL_REL = "standards/process/org-kernel.json";
const SCHEMA_REL = "standards/process/org-kernel.schema.json";

const read = async (rel) => JSON.parse(await readFile(path.join(REPO_ROOT, rel), "utf8"));

async function withKernelRepo(mutate, fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "org-kernel-"));
  try {
    const kernel = await read(KERNEL_REL);
    mutate(kernel);
    await mkdir(path.join(dir, "standards/process"), { recursive: true });
    await writeFile(path.join(dir, KERNEL_REL), JSON.stringify(kernel));
    await writeFile(path.join(dir, SCHEMA_REL), JSON.stringify(await read(SCHEMA_REL)));
    for (const target of ["standards/README.md", "standards/process/agent-prompt-overrides.md"]) {
      await writeFile(path.join(dir, target), "# Target\n");
    }
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function assertRules(mutate, expected) {
  await withKernelRepo(mutate, async (dir) => {
    const findings = await checkOrgKernelContract(dir);
    assert.deepEqual([...new Set(findings.map((item) => item.rule))], expected);
  });
}

test("the repository org kernel passes and stays within the hard caps", async () => {
  assert.deepEqual(await checkOrgKernelContract(REPO_ROOT), []);
  const kernel = await read(KERNEL_REL);
  const markdown = renderOrgKernel(kernel);
  assert.ok(Buffer.byteLength(markdown) <= 500);
  assert.ok(markdown.trimEnd().split("\n").length <= 10);
  assert.ok(Buffer.byteLength(renderOrgKernelReanchor(kernel)) <= 160);
});

test("rendering is one bullet per rule and the reanchor holds only flagged rules", () => {
  const kernel = {
    rules: [
      { id: "a", label: "A", text: "long a", reanchor: true, reanchorText: "short a" },
      { id: "b", label: "B", text: "long b", reanchor: false },
      { id: "c", label: "C", text: "long c", reanchor: true },
    ],
  };
  assert.equal(renderOrgKernel(kernel), "- A: long a\n- B: long b\n- C: long c\n");
  assert.equal(renderOrgKernelReanchor(kernel), "short a; long c");
});

test("an org kernel that breaks its schema fails closed", async () => {
  for (const mutate of [
    (kernel) => delete kernel.org,
    (kernel) => (kernel.schemaVersion = 2),
    (kernel) => (kernel.scope = "repo"),
    (kernel) => (kernel.extra = true),
    (kernel) => (kernel.rules = []),
    (kernel) => delete kernel.rules[0].reanchor,
    (kernel) => (kernel.rules[0].text = "two\nlines"),
    (kernel) => (kernel.budget.maxBytes = 501),
    (kernel) => (kernel.budget.maxLines = 11),
    (kernel) => (kernel.budget.reanchorMaxBytes = 161),
  ]) {
    await assertRules(mutate, ["org-kernel-schema"]);
  }
});

test("duplicate rule ids fail closed", async () => {
  await assertRules(
    (kernel) => (kernel.rules[1].id = kernel.rules[0].id),
    ["org-kernel-duplicate-rule"],
  );
});

test("a pointer that does not resolve to a file fails closed", async () => {
  for (const target of ["standards/missing.md", "standards/process", "../outside.md"]) {
    await assertRules((kernel) => (kernel.pointers.overrides = target), ["org-kernel-pointer"]);
  }
});

test("byte, line and reanchor budget overflows fail closed", async () => {
  await assertRules((kernel) => (kernel.rules[0].text = "é".repeat(250)), ["org-kernel-max-bytes"]);
  await assertRules((kernel) => (kernel.budget.maxLines = 1), ["org-kernel-max-lines"]);
  await assertRules(
    (kernel) => {
      kernel.rules[0].reanchor = true;
      kernel.rules[0].reanchorText = "x".repeat(161);
    },
    ["org-kernel-reanchor-max-bytes"],
  );
});

test("unreadable kernel JSON and a kernel without its schema fail closed", async () => {
  await withKernelRepo(
    () => {},
    async (dir) => {
      await writeFile(path.join(dir, KERNEL_REL), "{");
      assert.equal((await checkOrgKernelContract(dir))[0].rule, "org-kernel-unreadable");
      await rm(path.join(dir, KERNEL_REL));
      assert.equal((await checkOrgKernelContract(dir))[0].rule, "org-kernel-unreadable");
    },
  );
});

test("the repository scan includes the org kernel contract", async () => {
  await withKernelRepo(
    (kernel) => (kernel.pointers.standardsIndex = "standards/missing.md"),
    async (dir) => {
      const findings = await scanRepoContracts({ root: dir, useGit: false });
      assert.ok(findings.some((item) => item.rule === "org-kernel-pointer"));
    },
  );
});
