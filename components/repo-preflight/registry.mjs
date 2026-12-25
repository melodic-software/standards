import { actionsLockAdapter } from "./adapters/actions-lock-adapter.mjs";
import { astGrepAdapter } from "./adapters/ast-grep-adapter.mjs";
import { lineEndingsAdapter } from "./adapters/line-endings-adapter.mjs";
import { literalBanAdapter } from "./adapters/literal-ban-adapter.mjs";
import { policyRatchetsAdapter } from "./adapters/policy-ratchets-adapter.mjs";
import { powershellAnalyzerAdapter } from "./adapters/powershell-analyzer-adapter.mjs";
import { prContractAdapter } from "./adapters/pr-contract-adapter.mjs";
import { runnerRolesAdapter } from "./adapters/runner-roles-adapter.mjs";
import { varsRegistryAdapter } from "./adapters/vars-registry-adapter.mjs";
import { workflowPoliciesAdapter } from "./adapters/workflow-policies-adapter.mjs";
import { zizmorAdapter } from "./adapters/zizmor-adapter.mjs";
import {
  PROFILES,
  PreflightConfigurationError,
  SURFACES,
  validatePreflightCheck,
} from "./contracts.mjs";

const DEFAULT_ADAPTERS = Object.freeze([
  prContractAdapter,
  runnerRolesAdapter,
  actionsLockAdapter,
  varsRegistryAdapter,
  literalBanAdapter,
  policyRatchetsAdapter,
  lineEndingsAdapter,
  astGrepAdapter,
  powershellAnalyzerAdapter,
  workflowPoliciesAdapter,
  zizmorAdapter,
]);

export function createPreflightRegistry(adapters = DEFAULT_ADAPTERS) {
  const byId = new Map();
  const ordered = [];

  for (const adapter of adapters) {
    validatePreflightCheck(adapter);
    if (byId.has(adapter.id)) {
      throw new PreflightConfigurationError(`Duplicate preflight adapter id: "${adapter.id}"`);
    }
    byId.set(adapter.id, adapter);
    ordered.push(adapter);
  }

  function assertKnownIds(ids, flagName) {
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new PreflightConfigurationError(
        `Unknown check id(s) in ${flagName}: ${unknown.join(", ")}. Available checks: ${[...byId.keys()].join(", ")}.`,
      );
    }
  }

  return Object.freeze({
    list: () => Object.freeze([...ordered]),
    get: (id) => byId.get(id) ?? null,
    select: ({ surface, profile = "fast", only = [], skip = [] }) => {
      if (!SURFACES.includes(surface)) {
        throw new PreflightConfigurationError(`Unsupported preflight surface: ${String(surface)}`);
      }
      if (!PROFILES.includes(profile)) {
        throw new PreflightConfigurationError(
          `Unsupported preflight profile "${profile}". Expected one of: ${PROFILES.join(", ")}.`,
        );
      }
      assertKnownIds(only, "--only");
      assertKnownIds(skip, "--skip");

      for (const id of only) {
        const adapter = byId.get(id);
        if (!adapter.surfaces.includes(surface)) {
          throw new PreflightConfigurationError(
            `Check "${id}" does not support surface "${surface}" (supported: ${adapter.surfaces.join(", ")}).`,
          );
        }
      }

      const onlySet = new Set(only);
      const skipSet = new Set(skip);

      return ordered.filter((adapter) => {
        if (!adapter.surfaces.includes(surface)) {
          return false;
        }
        if (skipSet.has(adapter.id)) {
          return false;
        }
        if (onlySet.size > 0) {
          return onlySet.has(adapter.id);
        }
        return adapter.profiles.includes(profile);
      });
    },
  });
}

export const defaultRegistry = createPreflightRegistry();
