#!/usr/bin/env bash
# Installs or updates the Rigorup QA plugin from this folder (Mac).
# Run it with Antigravity closed: ./update.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

stop() { echo "$1"; exit 1; }

if pgrep -x Antigravity >/dev/null 2>&1; then
  stop "Antigravity is open. Quit it completely (Cmd+Q), then run update again."
fi
for tool in git node agy; do
  command -v "$tool" >/dev/null 2>&1 || stop "$tool was not found. Install it (see README.md, Install), then run update again."
done

echo "Downloading the latest version..."
git -C "$here" pull --ff-only || stop "Could not download the update. Check the internet connection and your GitHub sign-in, then run update again."

# Install from a clean copy without the .git folder, which Antigravity would otherwise copy too.
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/rigorup-qa"
(cd "$here" && tar --exclude=.git -cf - .) | (cd "$stage/rigorup-qa" && tar -xf -)
# Tells the plugin where this folder is, so its update notice can point here.
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ dir: process.argv[2] }))' "$stage/rigorup-qa/install-source.json" "$here"
agy plugin install "$stage/rigorup-qa" || stop "Antigravity could not install the plugin. Make sure it is closed, then run update again."

version="$(node -p 'require(process.argv[1]).version' "$here/plugin.json")"
echo "Rigorup QA plugin $version is installed. Open Antigravity again; you stay signed in."
