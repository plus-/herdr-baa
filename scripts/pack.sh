#!/bin/sh
# Builds the release archive from the tracked files: dist/herdr-baa-<VERSION>.tar.gz and dist/SHA256SUMS.
set -eu
cd "$(dirname "$0")/.."
v=$(cat VERSION)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/herdr-baa-$v"
git ls-files -- install.sh uninstall.sh VERSION LICENSE README.md RECIPE.md keys.json daemon mods scripts |
  while IFS= read -r f; do mkdir -p "$stage/herdr-baa-$v/$(dirname "$f")" && cp -p "$f" "$stage/herdr-baa-$v/$f"; done
mkdir -p dist
COPYFILE_DISABLE=1 tar -czf "dist/herdr-baa-$v.tar.gz" -C "$stage" "herdr-baa-$v"
(cd dist && shasum -a 256 "herdr-baa-$v.tar.gz" > SHA256SUMS)
echo "dist/herdr-baa-$v.tar.gz"
