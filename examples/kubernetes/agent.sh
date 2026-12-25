# Sends anonymous GET requests, so that a real box has traffic without a model or a credential.
# `read` with a timeout is a pause that starts no other program in the box.
coproc HOLD { read -r; }

while true; do
  for url in $URLS; do
    printf 'GET %s ' "$url"
    /usr/bin/curl -s -m 10 -o /dev/null -w '%{http_code}\n' "$url" || echo "stopped"
    # Slow on purpose: these are other people's servers.
    read -r -t 8 -u "${HOLD[0]}"
  done
done
