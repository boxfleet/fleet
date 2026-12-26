#!/usr/bin/env bash
# Runs the simulator without a network and with limits. The hub calls this with `--stdin`.
exec docker run --rm -i --init --network none --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges --memory 512m --cpus 1 --pids-limit 64 box-policy-simulate "$@"
