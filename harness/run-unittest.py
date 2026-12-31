"""Run unittest with its own arguments, and in CI fail when a test is skipped.

Usage: run-unittest.py discover -s <folder> -p <pattern>
"""

import os
import sys
import unittest

result = unittest.main(module=None, exit=False).result
# Why: a skip in setUpModule or setUpClass leaves testsRun at 0.
found = result.testsRun > 0 or result.skipped
passed = result.wasSuccessful() and found
if os.environ.get("CI") == "true" and result.skipped:
    passed = False
    print(
        "\nFAIL  CI installs every tool, so a skipped test is a failure."
        " Install the missing tool before this step.",
        file=sys.stderr,
    )
    for test, reason in result.skipped:
        print(f"      | {test}: {reason}", file=sys.stderr)
sys.exit(0 if passed else 1)
