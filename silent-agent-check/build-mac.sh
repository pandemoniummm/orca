# build-mac.sh <new sha>: this change as a packaged app, signed with a throwaway certificate made here, beside the published v1.4.329 package.
set -euo pipefail
d=$RUNNER_TEMP/check out=$RUNNER_TEMP/results V=1.4.329
F=Orca-$V-arm64-mac.zip H=ea299b631a7a090de2b4a646d329a282aa1737e44a20d597cfe3719f2a3534f1
at(){ echo "$(( $(date +%s) - STARTED ))s $*" | tee -a "$out/builds"; }
quiet(){ local l="$RUNNER_TEMP/$1.log"; shift; "$@" > "$l" 2>&1 || { echo "FAILED $*"; tail -60 "$l" | sed -E 's#/(Users|home)/[^/]+#<home>#g' | tee "$out/failed-$(basename "$l")"; exit 1; }; }
cd "$GITHUB_WORKSPACE"; test "$(git rev-parse HEAD)" = "$1"
# A certificate that exists only on this machine and only for this build.
s=$RUNNER_TEMP/signing; mkdir -m 700 "$s"; k=$s/id.keychain-db
printf '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Restart Check\n[ext]\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\nbasicConstraints=critical,CA:false\n' > "$s/cnf"
cat > "$s/make.sh" <<'S'
set -euxo pipefail; s=$1 k=$1/id.keychain-db
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$s/cnf" -keyout "$s/key" -out "$s/crt"; /usr/bin/openssl pkcs12 -export -inkey "$s/key" -in "$s/crt" -out "$s/p12" -passout pass:proof
security create-keychain -p proof "$k"; security set-keychain-settings "$k"; security unlock-keychain -p proof "$k"; security import "$s/p12" -f pkcs12 -k "$k" -P proof -T /usr/bin/codesign; security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k proof "$k"
security list-keychains -d user -s "$k"; sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$s/crt"; security find-identity -v -p codesigning
/bin/cp /bin/ls "$s/try"; codesign --force --sign 'Restart Check' "$s/try"; codesign -dvv "$s/try"
S
# The trusted copy of the certificate has no key, so signing must be told which keychain to use.
mkdir "$s/bin"; printf '#!/bin/bash\ncase " $* " in *" --sign "*) case " $* " in *" --keychain "*) ;; *) exec /usr/bin/codesign --keychain "%s" "$@";; esac;; esac\nexec /usr/bin/codesign "$@"\n' "$k" > "$s/bin/codesign"; chmod 755 "$s/bin/codesign"
export PATH="$s/bin:$PATH"
quiet sign bash "$s/make.sh" "$s"; tail -12 "$RUNNER_TEMP/sign.log" | sed -E 's#/(Users|home)/[^/]+#<home>#g' >> "$out/builds"
( mkdir -p "$RUNNER_TEMP/real" && cd "$RUNNER_TEMP/real" && echo '{"private":true}' > package.json && quiet real npm install --no-audit --no-fund @openai/codex@0.177.3 @anthropic-ai/claude-code@2.1.354 ) & real=$!
( quiet old curl -fsSL --retry 3 -o "$RUNNER_TEMP/$F" "https://github.com/stablyai/orca/releases/download/v$V/$F"; got=$(shasum -a 256 "$RUNNER_TEMP/$F" | cut -d' ' -f1); echo "v$V package sha256 published $H downloaded $got" >> "$out/builds"; [ "$got" = "$H" ]; mkdir -p "$RUNNER_TEMP/apps/old"; ditto -x -k "$RUNNER_TEMP/$F" "$RUNNER_TEMP/apps/old"; codesign --verify --deep --strict "$RUNNER_TEMP/apps/old/Orca.app" ) & old=$!
( quiet native pnpm run build:native; quiet host node config/scripts/native-build/build-orca-terminal-host.mjs; quiet side node config/scripts/native-build/build-orca-sidecar.mjs; at native parts ) & nat=$!
quiet wsl pnpm run build:wsl-guest; quiet cli pnpm run build:cli; quiet vite pnpm run build:electron-vite; at app code; quiet web pnpm run build:web-from-renderer:manifest; quiet mobile pnpm run build:mobile-web; at pages
wait $nat; wait $real; wait $old
export CSC_NAME='Restart Check' CSC_KEYCHAIN=$k ORCA_REUSE_PREPARED_NATIVE_RUNTIME=1 ORCA_BUILD_COMMIT=$1
quiet runtime node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=electron
quiet pack pnpm exec electron-builder --config config/electron-builder.config.cjs --mac dir --arm64 --publish never; at packaged
mkdir -p "$RUNNER_TEMP/apps/new"; mv dist/mac-arm64/Orca.app "$RUNNER_TEMP/apps/new/Orca.app"
for b in old new; do a=$RUNNER_TEMP/apps/$b/Orca.app; codesign --verify --strict "$a" && echo "$b outer signature ok" >> "$out/builds"; r=$(codesign --display -r- "$a" 2>/dev/null | sed -n 's/^designated => //p'); echo "$b requirement: $r" >> "$out/builds"
 codesign --verify --strict -R "=$r" "$a/Contents/Helpers/Orca Agents.app" && echo "$b: its service program meets the app's own requirement" >> "$out/builds" || echo "$b: service program does NOT meet it" >> "$out/builds"
 echo "$b version $(plutil -extract CFBundleShortVersionString raw "$a/Contents/Info.plist")" >> "$out/builds"; done
security delete-keychain "$k"; find "$s" -type f -delete
echo "APP_OLD=$RUNNER_TEMP/apps/old/Orca.app/Contents/MacOS/Orca" >> "$GITHUB_ENV"; echo "APP_NEW=$RUNNER_TEMP/apps/new/Orca.app/Contents/MacOS/Orca" >> "$GITHUB_ENV"
( cd "$RUNNER_TEMP/real"; HOME=$(mktemp -d) node_modules/.bin/codex --version; HOME=$(mktemp -d) node_modules/.bin/claude --version ) | tee -a "$out/builds"
echo "source $1 on $(uname -sm) $(sw_vers -productVersion)" >> "$out/builds"; cat "$out/builds"
