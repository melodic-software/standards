# Node runtime

The organization-wide Node.js runtime pin. The exported payload is the
root-canonical [`.node-version`](../../.node-version), discovered by fnm,
setup-node, and other version managers.

This component owns only the runtime floor. It does not share `package.json`,
package-manager choices, dependencies, scripts, or repository-specific Node
behavior. Managed consumers do not edit the pin. The
[version-bump policy](../../.github/version-bump/policy.yaml) raises it here
within its Node major, and synchronization propagates the exact file in a pull
request that each consumer's CI checks. A repository that needs another pin
[opts out](../../distribution/ESCAPE-HATCHES.md#opting-a-repository-out-of-a-managed-component).

The root location is the canonical source, so this source slice needs no
duplicate config, fixture, or test.
