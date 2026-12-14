#!/usr/bin/env bash
# Local signed release build of Pantry Chef (no EAS). Pattern copied from fantasy-football + photo-cleanup/android build-apk.sh, own keystore.
# Usage: bash build-apk.sh   (from anywhere; finds its own folder). Deploy values come from app/config.local.json (gitignored);
# without it the build uses app/config.example.json (placeholders: it builds, but has no update channel and can't publish).
set -euo pipefail
export JAVA_HOME=$HOME/jdk17 ANDROID_HOME=$HOME/android-sdk
export PATH=$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH
ROOT=$(cd "$(dirname "$0")" && pwd); APP=$ROOT/app
CFG=$APP/config.local.json; [ -f "$CFG" ] || { CFG=$APP/config.example.json; echo "NOTE: app/config.local.json missing, building with config.example.json" >&2; }
cd $APP
# v0.0.7+: the app bundle holds NO deploy values (updates come from public GitHub Releases, see src/config.ts). Never let Metro see
# config.local.json (keystore password, here.now slug / secret paths). Remove the old generated file if a previous build left one.
rm -rf src/generated
AJ=$(node -e "const a=require('./app.json').expo;console.log(a.version+':'+a.android.versionCode)")
VT=$(node -e "const s=require('fs').readFileSync('src/version.ts','utf8');console.log(s.match(/VERSION_NAME = '([^']+)'/)[1]+':'+s.match(/VERSION_CODE = (\\d+)/)[1])")
[ "$AJ" = "$VT" ] || { echo "Version mismatch: app.json $AJ vs src/version.ts $VT" >&2; exit 1; }
# Update check derives versionCode from the release tag vX.Y.Z, so enforce versionCode = X*10000 + Y*100 + Z.
node -e "const [n,c]=process.argv[1].split(':');const m=n.split('.').map(Number);process.exit(m[0]*10000+m[1]*100+m[2]===Number(c)?0:1)" "$AJ" || { echo "versionCode must equal X*10000+Y*100+Z for version $AJ" >&2; exit 1; }
V=${AJ%%:*}
npx tsc --noEmit -p . && npx tsx tests/logic.test.ts | tail -1 && npx tsx tests/receipt.test.ts | tail -1 && npx tsx tests/config.test.ts | tail -1 && npx tsx tests/cooking.test.ts | tail -1 && npx tsx tests/nutrition.test.ts | tail -1 && npx tsx tests/warnings.test.ts | tail -1 && npx tsx tests/intake.test.ts | tail -1 && npx tsx tests/recipesort.test.ts | tail -1 && npx tsx tests/update.test.ts | tail -1 && npx tsx tests/reminders.test.ts | tail -1
# v0.0.6: camera preview as TextureView (see tools/patch-expo-camera.js); also runs on npm install (postinstall)
node $ROOT/tools/patch-expo-camera.js
[ -d android ] || npx expo prebuild -p android --no-install
echo "sdk.dir=$ANDROID_HOME" > android/local.properties
G=android/app/build.gradle
# keep the native project's version in step with app.json (prebuild only runs when android/ is missing)
sed -i -E "s/^( *)versionCode [0-9]+/\1versionCode ${AJ##*:}/; s/^( *)versionName \"[^\"]*\"/\1versionName \"${AJ%%:*}\"/" $G
grep -q "versionCode ${AJ##*:}$" $G || { echo "could not set versionCode in $G" >&2; exit 1; }
if ! grep -q "PC_RELEASE_SIGNING" $G; then
python3 - "$G" <<'PY'
import sys
p=sys.argv[1]; s=open(p).read()
s=s.replace("""    signingConfigs {
        debug {""","""    signingConfigs {
        release { // PC_RELEASE_SIGNING
            storeFile file(System.getenv('PC_KEYSTORE'))
            storePassword System.getenv('PC_KEYPASS')
            keyAlias 'pantrychef'
            keyPassword System.getenv('PC_KEYPASS')
        }
        debug {""",1)
i=s.index("        release {\n            // Caution!")
j=s.index("signingConfig signingConfigs.debug",i)
s=s[:j]+"signingConfig signingConfigs.release"+s[j+len("signingConfig signingConfigs.debug"):]
open(p,'w').write(s)
PY
fi
export PC_KEYSTORE=$ROOT/keys/pantrychef.keystore
export PC_KEYPASS=$(jq -r .keystorePassword "$CFG")
cd android
./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a,x86_64 -Dorg.gradle.jvmargs="-Xmx3g -XX:MaxMetaspaceSize=768m" -Pkotlin.daemon.jvmargs=-Xmx1536m --max-workers=2 --no-daemon
OUT=app/build/outputs/apk/release/app-release.apk
BADGE=$($(ls -d $ANDROID_HOME/build-tools/* | tail -1)/aapt2 dump badging $OUT | awk "NR==1")
echo "$BADGE" | grep -q "versionCode='${AJ##*:}' versionName='${AJ%%:*}'" || { echo "APK version mismatch: $BADGE" >&2; exit 1; }
# Leak check BEFORE the APK goes to dist/: no keystore password / install path / neverPublishTo slug anywhere inside it.
bash $ROOT/tools/apk-leak-check.sh "$PWD/$OUT" "$CFG" || { echo "APK contains private config; NOT copying to dist/" >&2; rm -f "$OUT"; exit 1; }
mkdir -p $ROOT/dist && cp $OUT $ROOT/dist/PantryChef-v$V.apk
# v0.0.9: publish the APK's SHA-256 with every release (the app refuses an update that has none). Sidecar in sha256sum format next to the APK,
# plus the exact line to put in the GitHub Release body. Both are re-checked against the APK by tools/make_site.sh and publish.sh.
( cd $ROOT/dist && sha256sum -b PantryChef-v$V.apk | awk '{print tolower($1) "  " "PantryChef-v'$V'.apk"}' > PantryChef-v$V.apk.sha256 )
echo "sha256: $(awk '{print $1}' $ROOT/dist/PantryChef-v$V.apk.sha256)" > $ROOT/dist/PantryChef-v$V.release-body-line.txt
echo "Release body line (paste under 'versionCode: ${AJ##*:}'):"; cat $ROOT/dist/PantryChef-v$V.release-body-line.txt
$ANDROID_HOME/build-tools/35.0.0/apksigner verify --print-certs $ROOT/dist/PantryChef-v$V.apk | grep -E "Signer #1 certificate (DN|SHA-256)"
ls -la $ROOT/dist
echo BUILD_OK
