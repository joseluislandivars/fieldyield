#!/bin/bash
set -eu
cd "$(dirname "$0")"
trap 'if [ "$?" -ne 0 ]; then echo "Setup stopped. Check the message above, then reopen Start.command to retry."; read -r -p "Press Return to close." || true; fi' EXIT
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
# Finder does not load shell version managers.
for bin in "${NVM_DIR:-$HOME/.nvm}"/versions/node/v24.*/bin; do
  if [ -x "$bin/node" ] && [ -x "$bin/npm" ]; then export PATH="$bin:$PATH"; fi
done
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0] !== "24"))' 2>/dev/null || ! command -v npm >/dev/null; then
  case "$(uname -m)" in
    arm64) arch=arm64; sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    x86_64) arch=x64; sha=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    *) echo "This Mac needs Node.js 24."; exit 1 ;;
  esac
  name="node-v24.24.0-darwin-$arch"
  if [ ! -x ".local-node/$name/bin/npm" ]; then
    echo "Downloading Node.js 24 into this folder…"
    mkdir -p .local-node
    archive=".local-node/$name.tar.gz"
    curl -fL --retry 3 "https://nodejs.org/dist/v24.24.0/$name.tar.gz" -o "$archive"
    echo "$sha  $archive" | shasum -a 256 -c -
    tar -xzf "$archive" -C .local-node
    rm "$archive"
  fi
  export PATH="$PWD/.local-node/$name/bin:$PATH"
fi
node scripts/local.mjs "$@"
