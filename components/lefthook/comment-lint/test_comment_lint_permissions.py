from __future__ import annotations

import unittest

from test_comment_lint import flagged

WORKFLOW = ".github/workflows/ci.yml"


class PermissionReason(unittest.TestCase):
    def test_reason_on_workflow_level_permission_passes(self) -> None:
        text = (
            "on: push\n"
            "permissions:\n"
            "  contents: read\n"
            "  pull-requests: write # posts the review summary\n"
            "  issues: none # keeps issue writes off\n"
        )
        self.assertEqual(flagged(WORKFLOW, text), [])

    def test_reason_on_job_level_permission_passes(self) -> None:
        text = (
            "jobs:\n"
            "  status:\n"
            "    permissions:  # scopes for the status writer\n"
            "      actions: write # re-runs the red contract-only runs\n"
            "\n"
            "      contents: read\n"
            "      id-token: write # exchanges the OIDC token\n"
            "    runs-on: ubuntu-latest\n"
        )
        self.assertEqual(flagged(WORKFLOW, text, added=[(4, 7)]), [])

    def test_reason_on_yaml_extension_workflow_passes(self) -> None:
        text = "permissions:\n  statuses: read # reads the commit statuses\n"
        self.assertEqual(flagged(".github/workflows/ci.yaml", text), [])

    def test_reason_on_contents_read_fails(self) -> None:
        text = "permissions:\n  contents: read # clones the repository\n  statuses: write # x\n"
        self.assertEqual(flagged(WORKFLOW, text), [2])

    def test_permission_shaped_line_outside_permissions_block_fails(self) -> None:
        text = (
            "jobs:\n"
            "  a:\n"
            "    steps:\n"
            "      - uses: ./local\n"
            "        with:\n"
            "          statuses: write # passed to the action as an input\n"
            "    pull-requests: write # under the job, not its permissions\n"
        )
        self.assertEqual(flagged(WORKFLOW, text), [6, 7])

    def test_line_after_permissions_block_ends_fails(self) -> None:
        text = (
            "permissions:\n  contents: read\nenv:\n  mode: write # not a permission\n"
        )
        self.assertEqual(flagged(WORKFLOW, text), [4])

    def test_permission_value_outside_read_write_none_fails(self) -> None:
        text = "permissions:\n  checks: admin # no such access level\n"
        self.assertEqual(flagged(WORKFLOW, text), [2])

    def test_full_line_comment_in_permissions_block_fails(self) -> None:
        text = "permissions:\n  # posts the review summary\n  pull-requests: write\n"
        self.assertEqual(flagged(WORKFLOW, text), [2])

    def test_permissions_block_outside_workflow_directory_fails(self) -> None:
        text = "permissions:\n  pull-requests: write # posts the review summary\n"
        for path in (
            "config.yml",
            "src/.github/workflows/ci.yml",
            ".github/workflows/sub/ci.yml",
        ):
            with self.subTest(path=path):
                self.assertEqual(flagged(path, text), [2])


if __name__ == "__main__":
    unittest.main()
