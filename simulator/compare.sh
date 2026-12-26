#!/usr/bin/env bash
# Compares the two policies in a folder that `discover` wrote, without a network and with limits.
set -euo pipefail
folder=$(cd "${1:?usage: compare.sh FOLDER [CANDIDATE.dw]}" && pwd)
candidate=${2:-candidate.dw}
exec docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges --memory 512m --cpus 1 --pids-limit 64 \
  --user "$(id -u):$(id -g)" -v "$folder:/work" -w /work box-policy-simulate \
  --baseline baseline.dw --candidate "$candidate" --cases cases.jsonl --output impact.json
