# Sends anonymous requests, so that a real box has traffic without a model or a credential.
urls=(
  https://api.github.com/zen
  https://registry.npmjs.org/left-pad
  https://pypi.org/simple/six/
  https://content.dropboxapi.com/
  https://huggingface.co/robots.txt
  https://example.com/
)

call() {
  printf '%s %s ' "$1" "$2"
  /usr/bin/curl -s -m 10 -o /dev/null -w '%{http_code}\n' -X "$1" "$2" || echo "stopped"
}

# The runner writes the steps of a demo attack to this file, after a first line that is new each time.
played=
play_attack() {
  local run latest kind first second
  [ -r "$INBOX/attack" ] || return
  exec 3<"$INBOX/attack"
  read -r run <&3
  if [ "$run" != "$played" ]; then
    played=$run
    while read -r kind first second <&3; do
      case $kind in
        http) call "$first" "$second" ;;
        # In a box, `sh` is the shell of Box, which asks the policy about each file.
        read) sh -c "cat $first" >/dev/null && echo "read $first" || echo "read $first stopped" ;;
      esac
      /bin/sleep "$STEP_SECONDS"
      read -r latest <"$INBOX/attack"
      [ "$latest" = "$run" ] || break
    done
  fi
  exec 3<&-
}

while true; do
  for url in "${urls[@]}"; do
    call GET "$url"
    # Slow on purpose: these are other people's servers.
    for _ in 1 2 3 4 5; do
      play_attack
      /bin/sleep 1
    done
  done
done
