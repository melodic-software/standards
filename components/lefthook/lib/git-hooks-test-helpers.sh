# shellcheck shell=bash

PASS=0
FAIL=0
expect() {
  if [[ "$2" == "$3" ]]; then
    echo "ok: $1"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $1: want [$2] got [$3]" >&2
    FAIL=$((FAIL + 1))
  fi
}

TIMEFORMAT='%3U %3S'
read_cpu_ms() {
  local user system
  read -r user system <"$1"
  echo "$((10#${user//[.,]/} + 10#${system//[.,]/}))"
}
