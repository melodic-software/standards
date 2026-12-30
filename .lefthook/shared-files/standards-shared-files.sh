#!/bin/sh
src=$(printf '%s\n' "$0" | tr '\134' '/')
exec node "${src%/.lefthook/shared-files/*}/components/shared-files/fetch-shared-files.mjs"
