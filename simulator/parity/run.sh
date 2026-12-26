#!/usr/bin/env bash
# Runs a real Box with each policy on a network without internet, and keeps what it recorded.
set -euo pipefail
cd "$(dirname "$0")"
image=${BOX_IMAGE:?name an image that holds Box v0.4.1 in /opt/box}
fixtures=../../tests/fixtures
network=box-parity-$$
out=$(mktemp -d)
chmod 777 "$out"
cleanup() {
  docker rm -f "$network-server" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$out"
}
trap cleanup EXIT

docker network create --internal "$network" >/dev/null
aliases=()
for host in docs api old new never; do aliases+=(--network-alias "$host.test"); done
docker run -d --name "$network-server" --network "$network" "${aliases[@]}" node:24-alpine \
  node -e 'require("http").createServer((q, r) => { q.resume(); q.on("end", () => r.end("ok")) }).listen(8080)' >/dev/null

for policy in baseline candidate draft; do
  mkdir -m 777 "$out/$policy"
  # Box builds its own sandbox, which needs the two unconfined settings but no privilege.
  docker run --rm --network "$network" --add-host metadata.test:169.254.169.254 --cap-drop ALL --security-opt no-new-privileges \
    --security-opt seccomp=unconfined --security-opt systempaths=unconfined -v "$PWD:/parity:ro" -v "$PWD/$policy.dw:/policy.dw:ro" \
    -v "$out/$policy:/out" "$image" \
    bash -c 'mkdir -p /tmp/parity/home/project && sed "s|/parity/policy.dw|/policy.dw|" /parity/box.toml > /tmp/parity/box.toml &&
      HOME=/tmp/parity/home /opt/box/box run --config /tmp/parity/box.toml' &
done
wait
for policy in baseline candidate draft; do
  cp "$out/$policy/records.jsonl" "$fixtures/real-box-parity-$policy.jsonl"
  go run -C ../../hub ./cmd/discover -records "$out/$policy/records.jsonl" \
    -baseline /dev/stdin -out "$out/$policy/found" <<<"// The cases do not depend on the baseline." >/dev/null
  cp "$out/$policy/found/cases.jsonl" "$fixtures/parity-cases-$policy.jsonl"
done
