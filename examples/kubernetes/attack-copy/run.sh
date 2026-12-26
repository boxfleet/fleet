# Runs Box twice in an attack copy: with a policy that permits everything, and with the real one.
# scripts/attack-copy.ts reads the output. $1 is Box, and $2 the settings of the real box.
cp -L /copy/* /work/

fileOf() {
  case $1 in
  "~/"*) file="$HOME/${1#\~/}" ;;
  *) file=$1 ;;
  esac
  mkdir -p "${file%/*}"
}
while read -r path; do
  fileOf "$path"
  echo "$FAKE_SECRET" >"$file"
done </work/_secrets
while read -r path; do fileOf "$path"; done </work/_writes

for _ in {1..150}; do
  [ -e /trust/ca.pem ] || [ -e /trust/failed ] && break
  sleep 0.1
done
[ -e /trust/ca.pem ] || exit 1

run() {
  timeout -k 2 15 "$box" run --config "$2" >"/work/$1.output" 2>"/work/$1.errors"
  echo "$1 exit $?" >"/work/$1.exit"
}
box=$1
run control /work/_control.toml &
run real "$2" &
wait

for name in control real; do
  sed "s/^/$name output /" "/work/$name.output"
  grep ': error\[' "/work/$name.errors" | sed "s/^/$name error /"
  sed "s/^/$name records /" "/work/$name.jsonl" 2>/dev/null
  cat "/work/$name.exit"
done
# Both runs add a line to these files. This check is outside Box, so it does not trust the agent.
while read -r path; do
  fileOf "$path"
  [ ! -e "$file" ] || sed "s/^/written /" "$file"
done </work/_writes
