import { registerHooks } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const CONFIGURED_DIR_ENV = "GH_PREFLIGHT_CONFIGURED_PROVIDER_DIR";

export function configuredStandardsRoot(env = process.env) {
  const configured = String(env?.[CONFIGURED_DIR_ENV] ?? "").trim();
  return configured ? path.resolve(configured, "../..") : "";
}

export function resolvePackagesFromConfiguredCheckout(env = process.env) {
  const root = configuredStandardsRoot(env);
  if (!root) {
    return;
  }
  const parentURL = pathToFileURL(path.join(root, "package.json")).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        const isPackage = /^(?:@|\w)/u.test(specifier) && !URL.canParse(specifier);
        if (!isPackage || error.code !== "ERR_MODULE_NOT_FOUND") {
          throw error;
        }
        return nextResolve(specifier, { ...context, parentURL });
      }
    },
  });
}
