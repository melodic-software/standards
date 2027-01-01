import { loadVocabulary } from "./naming-lint.mjs";

export const FIXTURE_EXEMPTION = {
  path: ".github/workflows/*",
  rules: ["workflows-switch-missing"],
  reason: "Test fixture: workflows-switch.test.mjs covers the switch.",
};

export async function loadFixtureVocabulary() {
  const vocabulary = await loadVocabulary();
  return {
    ...vocabulary,
    calledWorkflowColumns: {},
    exemptions: [...vocabulary.exemptions, FIXTURE_EXEMPTION],
  };
}
