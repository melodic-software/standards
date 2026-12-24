#!/bin/sh
# shellcheck shell=sh
exec sh "${0%/*}/standards-yamllint.sh" "$@"
