# Sends anonymous GET requests, so that a real box has traffic without a model or a credential.
urls=(
  https://api.github.com/zen
  https://registry.npmjs.org/left-pad
  https://pypi.org/simple/six/
  https://content.dropboxapi.com/
  https://huggingface.co/robots.txt
  https://example.com/
)
while true; do
  for url in "${urls[@]}"; do
    printf '%s ' "$url"
    /usr/bin/curl -s -m 10 -o /dev/null -w '%{http_code}\n' "$url" || echo "stopped"
    # Slow on purpose: these are other people's servers.
    /bin/sleep 5
  done
done
