#!/usr/bin/env bash
set -euo pipefail

git config --file "$1" commit.gpgsign true
git config --file "$1" tag.gpgsign true
git config --file "$1" gpg.program false
