import { registerHooks } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const CONFIGURED_DIR_ENV = "GH_PREFLIGHT_CONFIGURED_PROVIDER_DIR";
const OWN_ROOT_URL = pathToFileURL(path.join(import.meta.dirname, "../..", path.sep)).href;

export function configuredStandardsRoot(env = process.env) {
  const configured = String(env?.[CONFIGURED_DIR_ENV] ?? "").trim();
  return configured ? path.resolve(configured, "../..") : "";
}

export function adviseOnMissingDependency(env = process.env) {
  return `Run 'npm ci' inside ${configuredStandardsRoot(env) || "melodic-software/standards"}.`;
}

export function resolvePackagesFromConfiguredCheckout(env = process.env) {
  const root = configuredStandardsRoot(env);
  if (!root) {
    return;
  }
  const parentURL = pathToFileURL(path.join(root, "package.json")).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const isPackage = /^(?:@|\w)/u.test(specifier) && !URL.canParse(specifier);
      // Why: the normal lookup from a hook checkout reaches the node_modules of the checked repository.
      const isImportedHere = context.parentURL?.startsWith(OWN_ROOT_URL);
      return nextResolve(
        specifier,
        isPackage && isImportedHere ? { ...context, parentURL } : context,
      );
    },
  });
}
