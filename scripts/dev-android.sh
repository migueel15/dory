#!/usr/bin/env bash
# Compila «Dory Dev» (variante devserver, net.dorlab.dory.dev) y la instala por
# ADB junto a la app estable, sin pasar por GitHub. Uso: dev-android.sh [SERIAL]
set -euo pipefail

cd "$(dirname "$0")/../mobile"
APK=android/app/build/outputs/apk/devserver/app-devserver.apk

# Gradle 8 no arranca con Java 25: usa un JDK 21 si lo hay.
if [ -z "${JAVA_HOME:-}" ]; then
  for jdk in /usr/lib/jvm/java-21-openjdk-* /usr/lib/jvm/temurin-21*; do
    [ -d "$jdk" ] && export JAVA_HOME="$jdk" && break
  done
fi
if [ -z "${ANDROID_HOME:-}" ]; then
  for sdk in "$HOME/Android/Sdk" "$HOME/Android/sdk"; do
    [ -d "$sdk" ] && export ANDROID_HOME="$sdk" && break
  done
fi
# El CLI de Capacitor pide Node 22 o más.
NODE=(node)
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || NODE=(npx -y -p node@22 -- node)

[ -d node_modules ] || npm ci
"${NODE[@]}" node_modules/@capacitor/cli/bin/capacitor sync android
# La clave con la que los entornos de desarrollo de este equipo dejan entrar a la app.
KEY="$HOME/.dory/dev-cache/app.key"
[ ! -f "$KEY" ] || export DORY_DEV_APP_KEY="$(cat "$KEY")"
# Clave de firma común para Dory Dev y Dory Prueba.
KEYSTORE="${DORY_DEV_KEYSTORE:-$HOME/.dory/dev-cache/dev.keystore}"
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  chmod 700 "$(dirname "$KEYSTORE")"
  KEYTOOL=keytool
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/keytool" ]; then
    KEYTOOL="$JAVA_HOME/bin/keytool"
  fi
  "$KEYTOOL" -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 \
    -alias dorydev -storepass dorydev -keypass dorydev \
    -keyalg RSA -keysize 2048 -validity 3650 \
    -dname "CN=Dory Dev,O=Dorlab,C=ES"
  chmod 600 "$KEYSTORE"
fi
export DORY_DEV_KEYSTORE="$KEYSTORE"
(cd android && ./gradlew -q assembleDevserver)

ADB=(adb ${1:+-s "$1"})
if ! out=$("${ADB[@]}" install -r "$APK" 2>&1); then
  echo "$out" >&2
  if grep -q INSTALL_FAILED_UPDATE_INCOMPATIBLE <<<"$out"; then
    echo "dev-android: Dory Dev está firmada con otra clave; desinstálala una vez con: ${ADB[*]} uninstall net.dorlab.dory.dev" >&2
  elif grep -q 'no devices' <<<"$out"; then
    echo "dev-android: conecta el móvil por Wi-Fi desde el panel Dispositivo de Dory o con adb pair/adb connect." >&2
  fi
  exit 1
fi
"${ADB[@]}" shell am start -n net.dorlab.dory.dev/net.dorlab.dory.MainActivity >/dev/null
echo "dev-android: Dory Dev instalada y abierta."
