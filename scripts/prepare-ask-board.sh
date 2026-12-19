#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

pin=4c33130f7f2eefc5ffa2e31a1ebd05266eff085e
repo=https://github.com/colony-2/askme.git
destination="web/app/.prepared-ask-board/$pin"
if [[ -f "$destination/dist/index.js" && -f "$destination/dist/style.css" ]]; then
  printf 'Using locally prepared @askme/practice-board from %s\n' "$pin"
  exit 0
fi

mkdir -p "$(dirname "$destination")"
scratch=$(mktemp -d "$(dirname "$destination")/stage.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
git init -q "$scratch/source"
git -C "$scratch/source" fetch --no-tags --depth=1 "$repo" "$pin"
git -C "$scratch/source" checkout -q --detach FETCH_HEAD
actual=$(git -C "$scratch/source" rev-parse HEAD)
printf 'Ask source SHA: %s\n' "$actual"
[[ "$actual" == "$pin" ]]
if [[ "${CORTEX_USE_PINNED_NPM:-0}" == 1 ]] || ! command -v npm >/dev/null; then
  npm_root=$(nix build --no-link --print-out-paths 'github:NixOS/nixpkgs/2ad48bb4ab952d317de4a966aa0af5822c5d3d34#nodejs-slim_24^npm')
  printf 'Using pinned npm output: %s\n' "$npm_root"
  export PATH="$npm_root/bin:$PATH"
fi
package="$scratch/source/packages/practice-board"
(cd "$package"; npm ci --ignore-scripts; npm run build)
mkdir "$scratch/export"
cp "$package/package.json" "$scratch/export/"
cp -R "$package/dist" "$scratch/export/"
rm -rf "$destination"
mv "$scratch/export" "$destination"
