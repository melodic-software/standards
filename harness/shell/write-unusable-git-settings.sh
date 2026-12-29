#!/usr/bin/env bash
set -euo pipefail

# Why: CI writes these as the user's settings, so a test that reaches them cannot commit or tag.
git config --file "$1" commit.gpgsign true
git config --file "$1" tag.gpgsign true
git config --file "$1" gpg.program false
