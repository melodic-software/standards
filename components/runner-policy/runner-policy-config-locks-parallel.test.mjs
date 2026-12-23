import assert from "node:assert/strict";
import { symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { auditRepository } from "./runner-policy.mjs";
import { BASE_POLICY, createTestHarness, HOSTED_WORKFLOW, SHA } from "./test-helpers.mjs";

const { audit, consumer, repository } = createTestHarness(test);

test("a leftover .github/runner-policy.json is ignored", async () => {
  const root = await consumer({ "ci.yml": HOSTED_WORKFLOW });
  await writeFile(path.join(root, ".github", "runner-policy.json"), "not JSON\n");
  assert.deepEqual(await auditRepository({ root }), []);
});

test("pin provenance is checked inside parallel step blocks", async () => {
  const root = await repository({
    workflows: {
      "ci.yml": `permissions: read-all
jobs:
  check:
    runs-on: ubuntu-24.04
    steps:
      - parallel:
          - uses: actions/checkout@${SHA} # deadbeef1234
`,
    },
  });
  assert.deepEqual(
    (await audit(root)).map(({ rule }) => rule),
    ["pin-provenance-drift"],
  );
});

test("a symlinked or ambiguous actions.lock fails closed", async () => {
  const symlinked = await repository({ workflows: { "ci.yml": HOSTED_WORKFLOW } });
  await writeFile(path.join(symlinked, "external.lock"), "version: 'v0.0.3'\n");
  await symlink(
    path.join(symlinked, "external.lock"),
    path.join(symlinked, ".github", "workflows", "actions.lock"),
  );
  const duplicateKeys = await repository({
    workflows: { "ci.yml": HOSTED_WORKFLOW },
    actionsLock: "version: 'v0.0.3'\nversion: 'v0.0.3'\n",
  });
  const valid = await repository({
    workflows: { "ci.yml": HOSTED_WORKFLOW },
    actionsLock: "version: 'v0.0.3'\n",
  });
  for (const [root, expected] of [
    [symlinked, ["actions-lock-parse"]],
    [duplicateKeys, ["actions-lock-parse"]],
    [valid, []],
  ]) {
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expected,
    );
  }
});

test("a repository-local call may use $/ in place of ./", async () => {
  for (const [reference, expected] of [
    ["$/.github/workflows/helper.yml", []],
    ["$/.github/workflows/../evil.yml", ["runner-target-contract"]],
  ]) {
    const root = await repository({
      workflows: {
        "caller.yml": `jobs:\n  call:\n    uses: ${reference}\n`,
        "helper.yml": `on:\n  workflow_call:\n${HOSTED_WORKFLOW}`,
      },
    });
    assert.deepEqual(
      (await audit(root)).map(({ rule }) => rule),
      expected,
      reference,
    );
  }
});

test("live canonical workflow contracts admit callers that name no runner and reject extra inputs, wrong or empty secrets, and permission or role drift", async () => {
  const resolveAllowedSecrets = (contract) => {
    let raw = contract.allowedSecrets ?? {};
    if (
      raw !== null &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      Object.hasOwn(raw, "$preset")
    ) {
      raw = BASE_POLICY.secretPresets[raw.$preset];
    }
    const candidates = Array.isArray(raw) ? raw : [raw];
    return candidates.find((entry) => Object.keys(entry).length > 1) ?? candidates[0] ?? {};
  };

  const deriveCaller = (reference, contract) => {
    const name = reference.slice(reference.lastIndexOf("/") + 1);
    const permissions = Array.isArray(contract.allowedCallerPermissions)
      ? { ...contract.allowedCallerPermissions[0] }
      : contract.allowedCallerPermissions
        ? { ...contract.allowedCallerPermissions }
        : contract.minimumCallerPermissions
          ? { ...contract.minimumCallerPermissions }
          : { contents: "read" };
    const secrets = { ...resolveAllowedSecrets(contract) };
    const withMap = {};
    if (contract.role && (!contract.roleDefault || contract.allowedInputs.includes("role"))) {
      withMap.role = contract.role;
    } else if (contract.roles?.length) {
      const matchedRole = contract.roles.find((role) =>
        Object.values(secrets).some((expr) =>
          expr.includes(`.${role.toUpperCase().replaceAll("-", "_")}_`),
        ),
      );
      withMap.role = matchedRole ?? contract.roles[0];
    }
    return {
      caller: { name, permissions, with: withMap, secrets },
      hasRole: Boolean(contract.role || contract.roles),
      exactPermissions: Boolean(contract.allowedCallerPermissions),
    };
  };

  const contractEntries = Object.entries(BASE_POLICY.approvedReusableWorkflowContracts);
  assert.ok(contractEntries.length > 0, "policy.json must define approved reusable contracts");
  const callerSuites = contractEntries.map(([reference, contract]) =>
    deriveCaller(reference, contract),
  );
  const callerByName = (name) => {
    const found = callerSuites.find(({ caller }) => caller.name === name);
    assert.ok(found, `expected contract for ${name} in policy.json`);
    return found.caller;
  };

  const renderCaller = ({ name, permissions, with: withMap, secrets }) => {
    const permsLines = Object.entries(permissions)
      .map(([k, v]) => `      ${k}: ${v}`)
      .join("\n");
    const withBlock =
      Object.keys(withMap).length > 0
        ? `    with:\n${Object.entries(withMap)
            .map(([k, v]) => `      ${k}: ${JSON.stringify(v)}`)
            .join("\n")}\n`
        : "";
    const secretsBlock =
      Object.keys(secrets).length > 0
        ? `    secrets:\n${Object.entries(secrets)
            .map(([k, v]) => `      ${k}: ${v}`)
            .join("\n")}\n`
        : "";
    return `permissions:\n  contents: read\njobs:\n  call:\n    permissions:\n${permsLines}\n    uses: melodic-software/ci-workflows/.github/workflows/${name}@main\n${withBlock}${secretsBlock}`;
  };

  const wrongSecretMap = (secrets) => {
    const [firstKey] = Object.keys(secrets);
    return { ...secrets, [firstKey]: `\${{ secrets.WRONG_${firstKey} }}` };
  };

  const expectContractFailure = async (label, caller) => {
    const root = await consumer({ "caller.yml": renderCaller(caller) });
    assert.deepEqual(
      (await auditRepository({ root })).map(({ rule }) => rule),
      ["runner-target-contract"],
      label,
    );
  };

  for (const { caller, hasRole, exactPermissions } of callerSuites) {
    const root = await consumer({ "caller.yml": renderCaller(caller) });
    assert.deepEqual(await auditRepository({ root }), [], `${caller.name} caller audits clean`);

    await expectContractFailure(`${caller.name} with unexpected input fails closed`, {
      ...caller,
      with: { ...caller.with, unexpected: "value" },
    });
    await expectContractFailure(`${caller.name} with an unapproved secret fails closed`, {
      ...caller,
      secrets: { ...caller.secrets, EXTRA_TOKEN: `\${{ secrets.EXTRA_TOKEN }}` },
    });
    if (Object.keys(caller.secrets).length > 0) {
      await expectContractFailure(`${caller.name} with empty secrets fails closed`, {
        ...caller,
        secrets: {},
      });
      await expectContractFailure(`${caller.name} with wrong secret expression fails closed`, {
        ...caller,
        secrets: wrongSecretMap(caller.secrets),
      });
    }
    if (exactPermissions) {
      await expectContractFailure(`${caller.name} with extra caller permission fails closed`, {
        ...caller,
        permissions: { ...caller.permissions, deployments: "write" },
      });
    }
    if (hasRole) {
      await expectContractFailure(`${caller.name} with wrong role fails closed`, {
        ...caller,
        with: { ...caller.with, role: "unexpected-role" },
      });
    }
  }

  const reviewCaller = callerByName("review-pull-request.yml");
  await expectContractFailure("review-pull-request.yml with contents write fails closed", {
    ...reviewCaller,
    permissions: {
      contents: "write",
      "id-token": "write",
      issues: "write",
      "pull-requests": "write",
    },
  });

  const mergeCaller = callerByName("merge-pull-request.yml");
  await expectContractFailure("merge-pull-request.yml with unapproved secret fails closed", {
    ...mergeCaller,
    secrets: { UNAPPROVED_MERGE_TOKEN: `\${{ secrets.UNAPPROVED_MERGE_TOKEN }}` },
  });
  await expectContractFailure("merge-pull-request.yml without id-token write fails closed", {
    ...mergeCaller,
    permissions: { contents: "read", "pull-requests": "write" },
  });

  const unblockCaller = callerByName("unblock-pull-request.yml");
  await expectContractFailure("unblock-pull-request.yml with PUSH_TOKEN fails closed", {
    ...unblockCaller,
    secrets: { ...unblockCaller.secrets, PUSH_TOKEN: `\${{ secrets.PUSH_TOKEN }}` },
  });
  await expectContractFailure("unblock-pull-request.yml with checks write fails closed", {
    ...unblockCaller,
    permissions: { actions: "read", checks: "write", contents: "read", "id-token": "write" },
  });

  const verifyCaller = callerByName("verify-trigger.yml");
  for (const [label, permissions] of [
    ["missing actions:read", { contents: "read", issues: "read" }],
    ["missing contents:read", { actions: "read", issues: "read" }],
    ["missing issues:read", { actions: "read", contents: "read" }],
  ]) {
    await expectContractFailure(`verify-trigger.yml ${label}`, { ...verifyCaller, permissions });
  }
});
