# all.sh <part>: isolation of both builds first, then the part's cases, v1.4.329 and the PR side by side.
set -uo pipefail
d=$RUNNER_TEMP/check; cd "$d"; N=$(node -p 'fs.realpathSync(process.execPath)'); mac=; [ "$(uname)" = Darwin ] && mac=1
one(){ "$N" run.mjs "$1" "$2" "$3" > "$OUT_DIR/$1-$2.log" 2>&1; local r=$?; echo "$1 $2 exit $r at $(( $(date +%s) - STARTED ))s"; grep -h '"RESULT"\|driverError' "$OUT_DIR/$1-$2.log" | cut -c1-400
 if [ $r != 0 ]; then mkdir -p "$OUT_DIR/db-$1-$2"; find "r/$1-$2/data" \( -name '*.db' -o -name '*.db-wal' \) -size -20M -exec cp {} "$OUT_DIR/db-$1-$2/" \; ; fi; }
pair(){ if [ $(( $(date +%s) - STARTED )) -gt 5200 ]; then echo "SKIPPED $1: out of time" | tee -a "$OUT_DIR/skipped"; return; fi; one old "$1" "$2" & local a=$!; one new "$1" $(($2+1)) & wait $a; wait $!; }
lane(){ local s=$1; shift; for c in "$@"; do pair $c $s; done; }
for b in old new; do "$N" run.mjs $b iso 0 | tee -a "$OUT_DIR/iso.log"; [ "${PIPESTATUS[0]}" = 0 ] || { echo "Isolation not proven, stopping"; exit 1; }; done
X=
case $1 in 1) C="give switchown switchplain fold";; 2) C="home restart due";; esac
[ $mac ] && [ $1 = 2 ] && C="home due"
[ -f "$d/only" ] && C=$(cat "$d/only") && X=
A= B=; for c in $C; do l=system; case $c in switch*) l=saved;; esac; A="$A codex-$l-$c" B="$B claude-$l-$c"; done
if [ $mac ]; then lane 0 $A $B $X; else lane 0 $A & l=$!; lane 2 $B $X; wait $l; fi
echo finished
