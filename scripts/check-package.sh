#!/bin/sh
# Fails unless the packed tarball in the given directory holds exactly what
# should ship: the compiled plugin, never sources or tests.
set -eu

dir="${1:?usage: check-package.sh <dir containing the .tgz>}"

count=0
for tarball in "$dir"/*.tgz; do
  [ -e "$tarball" ] || continue
  count=$((count + 1))
  listing=$(tar -tzf "$tarball")

  for required in package/package.json package/README.md package/LICENSE \
    package/dist/src/index.js package/dist/src/index.d.ts \
    package/dist/src/bridge.js package/dist/src/v1.js package/dist/src/v2.js; do
    if ! printf '%s\n' "$listing" | grep -qx "$required"; then
      echo "missing from $tarball: $required" >&2
      exit 1
    fi
  done

  if printf '%s\n' "$listing" | grep -E '^package/(src|tests|dist/tests)/'; then
    echo "$tarball ships sources or tests" >&2
    exit 1
  fi

  # Load the entry point from the unpacked tarball. The container has no
  # network, so claude-chatter resolves from /node_modules instead of an install.
  scratch=$(mktemp -d)
  tar -xzf "$tarball" -C "$scratch"
  node --input-type=module -e "
    const m = await import(process.argv[1]);
    const p = m.default;
    if (typeof p.id !== 'string' || typeof p.setup !== 'function' || typeof p.server !== 'function') process.exit(1);
    if (Object.keys(m).join() !== 'default') process.exit(2);
  " "$scratch/package/dist/src/index.js"
  rm -rf "$scratch"
done

if [ "$count" -eq 0 ]; then
  echo "no .tgz found in $dir" >&2
  exit 1
fi
echo "package contents ok ($count tarball)"
