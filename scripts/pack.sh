#!/bin/sh
# Builds release/araxia.tgz: one bundled command plus the approval page, no dependencies.
# Run it with: npx -y <release url>/araxia.tgz setup
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
npm run build -w @araxia/gate >/dev/null
version=$(node -p "require('./packages/gate/package.json').version")
stage=release/stage/araxia
rm -rf release
mkdir -p "$stage"
cp packages/gate/dist/araxia.mjs packages/gate/dist/approve.html LICENSE "$stage/"
cp packages/gate/README.md "$stage/README.md"
chmod +x "$stage/araxia.mjs"
node -e '
const pkg = {
  name: "araxia",
  version: process.argv[1],
  description: "Your agent asks. Your fingerprint answers, for exactly that and nothing else.",
  type: "module",
  bin: { araxia: "araxia.mjs" },
  files: ["araxia.mjs", "approve.html", "LICENSE", "README.md"],
  engines: { node: ">=22" },
  license: "MIT",
};
require("fs").writeFileSync(process.argv[2], JSON.stringify(pkg, null, 2) + "\n");
' "$version" "$stage/package.json"
(cd "$stage" && npm pack --silent --pack-destination "$root/release" >/dev/null)
mv "release/araxia-$version.tgz" release/araxia.tgz
rm -rf release/stage
shasum -a 256 release/araxia.tgz
echo "page sha256 $(cat packages/gate/approve.sha256)"
