#!/usr/bin/env bash
# release-notes.sh <tag>: prints what CHANGELOG.md says of this version. Stops if the tag is not
# the version of package.json, the only place that holds it.

set -euo pipefail

refuse() {
  echo "release: $1" >&2
  exit 1
}

tag="$1"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)"
# A pre-release would become `latest`.
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || refuse "'$version' in package.json is not a version like 1.2.3"
[ "$tag" = "v$version" ] || refuse "the tag is $tag, package.json is at $version"

# The substitution drops the empty lines at the end.
notes="$(awk -v title="## $version" '/^## /{ found = ($0 == title); next } found' CHANGELOG.md | sed '/./,$!d')"
[ -n "$notes" ] || refuse "CHANGELOG.md says nothing of $version"
echo "$notes"
