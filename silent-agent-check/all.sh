# all.sh <part>: isolation first, one plain start of each build, then the part's cases, both builds side by side.
set -uo pipefail
d=$RUNNER_TEMP/check; cd "$d"; N=$(node -p 'fs.realpathSync(process.execPath)')
one(){ "$N" run.mjs "$1" "$2" "$3" > "$OUT_DIR/$1-$2.log" 2>&1; echo "$1 $2 exit $? at $(( $(date +%s) - STARTED ))s"; grep -h '"RESULT"\|driverError' "$OUT_DIR/$1-$2.log" | cut -c1-400; }
pair(){ if [ $(( $(date +%s) - STARTED )) -gt "$([ "$(uname)" = Darwin ] && echo 4200 || echo 2900)" ]; then echo "SKIPPED $1: out of time" | tee -a "$OUT_DIR/skipped"; return; fi; one old "$1" "$2" & local a=$!; one new "$1" $(($2+1)) & wait $a; wait $!; }
lane(){ local s=$1; shift; for c in "$@"; do pair $c $s; done; }
if [ "$(uname)" = Linux ]; then Xvfb :87 -screen 0 1440x1000x24 -nolisten tcp -ac > /dev/null 2>&1 & x=$!; trap 'kill $x' EXIT; sleep 1; fi
for b in old new; do "$N" run.mjs $b iso 0 | tee -a "$OUT_DIR/iso.log"; [ "${PIPESTATUS[0]}" = 0 ] || { echo "Isolation not proven, stopping"; exit 1; }; done
four(){ pair $1 0 & local z=$!; [ -n "${2:-}" ] && pair $2 2; wait $z; }
case $1 in
 a) four claude-system-one claude-system-stop; four claude-system-next codex-system-one;;
 b) four claude-system-two claude-system-twosteer; four claude-system-twice claude-system-twicenext;;
 c) four claude-system-done claude-system-idle; if [ -e old-claude ]; then four claude-system-killed claude-system-oldcli; else four claude-system-killed; fi;;
 r) four claude-system-early7 codex-system-early7; four claude-system-quiet7 codex-system-quiet7; four claude-system-early codex-system-early;;
esac
echo finished
