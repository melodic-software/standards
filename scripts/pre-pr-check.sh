#!/usr/bin/env bash
set -euo pipefail

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

node components/bidi-unicode/check-bidi-unicode.mjs --root .
node components/runner-roles/runner-roles.mjs
node components/configuration-switches/switches.mjs
node components/configuration-switches/switch-docs.mjs check
node components/configuration-switches/check-vars-registry.mjs --root .
node components/issue-fields/fields.mjs
node components/pr-convention-policy/contract-docs.mjs check
node components/glossary-policy/check-glossaries.mjs --repo .
node components/adr-policy/check-adrs.mjs --repo .
node components/literal-ban-policy/check-literal-bans.mjs --root .
node components/literal-ban-policy/check-literal-bans.mjs --root . --policy components/literal-ban-policy/model-version.json
node components/markdown-existence/check-markdown-existence.mjs --root . --base-ref origin/main
node components/max-file-lines/check-max-file-lines.mjs --root .
node components/policy-ratchets/check-policy-ratchets.mjs --root .
bash harness/shell/with-test-git-settings.sh node --test --test-reporter=./harness/test-reporter.mjs --test-concurrency=4 \
  components/bidi-unicode/check-bidi-unicode.test.mjs \
  components/pr-convention-policy/contract-docs.test.mjs

if [[ -d "$repo_root/node_modules" ]]; then
  npm run test:repo-contracts
  npm run lint:repo-contracts
  npm run lint:dest-paths
  npm run lint:concurrency-policy
  npm run lint:runner-policy
  npm run lint:md
else
  echo "pre-pr-check: skipped node_modules-backed checks (test:repo-contracts, lint:repo-contracts, lint:dest-paths, lint:concurrency-policy, lint:runner-policy, lint:md); run 'npm ci --ignore-scripts' locally to include them" >&2
fi
