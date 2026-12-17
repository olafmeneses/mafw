#!/bin/sh
set -eu
case "$#:$*" in
  0:|1:--version) ;;
  *) printf '%s\n' 'Usage: sh MAFW-Linux-X64-Setup.run [--version]' >&2; exit 2 ;;
esac
temporary=$(mktemp -d "${TMPDIR:-/tmp}/MAFW-setup.XXXXXXXX")
trap 'rm -rf -- "$temporary"' EXIT
trap 'exit 1' HUP INT TERM
tail -n +PAYLOAD_LINE -- "$0" | tar -xz -C "$temporary"
"$temporary/MAFW/install.sh" "$@"
exit 0
