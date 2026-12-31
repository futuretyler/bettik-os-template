#!/bin/sh
# Starts Node for the programs of this home. The first Node on the PATH can be too old: Ubuntu has one of its own, and nvm
# changes the PATH of interactive shells only. BETTIK_NODE names the Node to use.
node=${BETTIK_NODE:-node}
if ! "$node" -e 'require("node:sqlite")' </dev/null >/dev/null 2>&1; then
    if version=$("$node" --version 2>/dev/null); then found="$(command -v "$node") is $version"; else found="Cannot run $node"; fi
    echo "Bettik needs Node 24 or newer, with node:sqlite. $found. Put Node 24 first on the PATH, or set BETTIK_NODE to its absolute path." >&2
    exit 1
fi
exec "$node" "$@"
