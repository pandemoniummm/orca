# The test group may only reach this machine itself, no agent or credential program outside the test, and no keychain.
set -euo pipefail
d=$RUNNER_TEMP/check out=$RUNNER_TEMP/results; N=$(dirname "$(node -p 'fs.realpathSync(process.execPath)')")
AG="acli agy aider amp ante antigravity auggie autohand cbc claude cline cn codebuddy codebuff codex command-code copilot crush cursor cursor-agent devin droid dsh dsh-tui dst freebuff gemini gh glab goose grok hermes jcode kilo kimi kimi-code kiro-cli mcode mimo minimax-code mistral-vibe muse omp openclaude openclaw opencode opencode2 openhands pi prime-agent qoder qodercli qodercn qoderclicn qwen reasonix rovodev traecli vibe vibe-acp zcode zcode-cli"
echo "$AG" > "$d/agents"; names=(); for x in $AG; do names+=(-o -name "$x"); done
# Every program on the machine with an agent's name loses its right to run, except the two pinned real ones.
roots=(/usr /opt); [ "$(uname)" = Darwin ] && roots=(/usr/local /opt /Applications); roots+=("$HOME" "$N")
sudo find "${roots[@]}" -xdev \( -path "$RUNNER_TEMP" -o -path "$GITHUB_WORKSPACE" -o -path '/Applications/Xcode*' -o -path /usr/share \) -prune -o \( -type f -o -type l \) \( -name __none__ "${names[@]}" \) -print 2>/dev/null | sort -u > "$d/found" || true
: > "$d/elsewhere"; while read -r f; do [ -f "$f" ] && [ -x "$f" ] || continue; sudo chmod a-x "$f" 2>/dev/null || true; [ -x "$f" ] && sudo mv "$f" "$f.away"; echo "$f" >> "$d/elsewhere"; done < "$d/found"
echo "agent-named programs made unusable: $(wc -l < "$d/elsewhere" | tr -d ' ')" >> "$out/firewall"; sed "s#$HOME#<home>#" "$d/elsewhere" >> "$out/firewall"
probe=$(python3 -c 'import socket;print(socket.gethostbyname("github.com"))')
vars=(PATH="$N:/usr/bin:/bin:/usr/sbin:/sbin" HOME="$HOME" USER="$USER" LOGNAME="$USER" LANG=en_US.UTF-8 RUNNER_TEMP="$RUNNER_TEMP" OUT_DIR="$out" APP_OLD="$APP_OLD" APP_NEW="$APP_NEW" LABEL="$LABEL" PROBE_IP="$probe" STARTED="$STARTED")
if [ "$(uname)" = Darwin ]; then
 group=everyone; gid=$(sudo -u "$USER" -g "$group" /usr/bin/id -g); test "$gid" != "$(id -g)"
 limited(){ sudo -u "$USER" -g "$group" /usr/bin/env -i "${vars[@]}" SHELL=/bin/zsh "$@"; }
 limited /usr/bin/nc -zw 4 "$probe" 443
 trap 'sudo pfctl -F rules >/dev/null 2>&1' EXIT
 printf 'pass quick on lo0 all\nblock return out quick proto { tcp udp } from any to any group %s\n' "$gid" | sudo pfctl -f - 2>/dev/null
 sudo pfctl -E 2>/dev/null
 sudo pfctl -sr 2>/dev/null >> "$out/firewall"; grep -q block "$out/firewall"
 k=$d/fixture.keychain-db; security create-keychain -p fixture "$k"; security unlock-keychain -p fixture "$k"; security list-keychains -s "$k"; security default-keychain -s "$k"; security add-generic-password -a invented -s qa-probe -w invented -A "$k"
 echo "keychain in use: $(security default-keychain | sed 's#.*/##' | tr -d '"')" >> "$out/firewall"
 for f in guard service; do sed -e "s#@AGENTS@#$(echo $AG | tr ' ' '|')#" -e "s#@CHECK@#$(cd "$d" && pwd -P)#" -e "s#@REAL@#$(cd "$RUNNER_TEMP/real" && pwd -P)#" -e "s#@HOME@#$HOME#" "$d/$f.sb.in" > "$d/$f.sb"; done
else
 python3 -c "import socket;socket.create_connection(('$probe',443),4)"
 printf '#!/bin/sh\necho "{\\"standIn\\":\\"$(basename "$0")\\",\\"absolute\\":true}" >> "$FIXTURE_ROOT/events"\nexit 1\n' > "$d/refuse"; chmod 755 "$d/refuse"
 U=$(id -u) G=$(id -g)
 limited(){ sudo unshare --net --ipc --mount sh -c 'ip link set lo up; for x in gdbus secret-tool busctl dbus-send keyctl kwallet-query pass; do [ -e /usr/bin/$x ] && mount --bind "'"$d"'/refuse" /usr/bin/$x; done; for x in /run/dbus /run/user; do [ -d $x ] && mount -t tmpfs none $x; done; exec setpriv --reuid '$U' --regid '$G' --clear-groups --no-new-privs env -i "$@"' sh "${vars[@]}" SHELL=/bin/bash "$@"; }
fi
if limited /usr/bin/python3 -c "import socket;socket.create_connection(('$probe',443),4)" 2>/dev/null; then echo 'External probe was not blocked'; exit 1; fi
python3 -c "import socket;socket.create_connection(('$probe',443),4)"
echo 'External TCP allowed before, blocked for test group, available for runner' >> "$out/firewall"
rc=0; limited /bin/bash "$d/all.sh" "$1" || rc=$?
if [ "$(uname)" = Darwin ]; then
 timeout=90; ( perl -e "alarm $timeout; exec @ARGV" /usr/bin/log show --last 50m --style compact --predicate 'sender == "Sandbox" AND eventMessage CONTAINS "deny"' > "$RUNNER_TEMP/denied" 2>/dev/null ) || true
 echo "turned away by the system sandbox (count, what):" >> "$out/firewall"; sed -nE 's/.*Sandbox: ([^(]+)\([0-9]+\) deny\([0-9]+\) (.*)/\1 \2/p' "$RUNNER_TEMP/denied" | sed -E "s#$HOME#<home>#g;s#/r/[^/ ]+#/r/*#g" | grep -E '^(Orca|orca|codex|claude|node|sh|zsh|bash)|/(security|osascript|launchctl)( |$)|fixture.keychain' | sort | uniq -c | sort -rn | head -40 >> "$out/firewall"
fi
exit $rc
