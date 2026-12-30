#!/usr/bin/env bash
# Compila «Dory Dev» (variante devserver, net.dorlab.dory.dev) y la instala por
# ADB junto a la app estable, sin pasar por GitHub. Uso: dev-android.sh [SERIAL]
set -euo pipefail

cd "$(dirname "$0")/.."

# dory-dev compila como el hub: clave de firma común y huella de versión, que la
# app usa para saber si hay una versión nueva.
if [ -z "${ANDROID_HOME:-}" ]; then
  for sdk in "$HOME/Android/Sdk" "$HOME/Android/sdk"; do
    [ -d "$sdk" ] && export ANDROID_HOME="$sdk" && break
  done
fi
APK=$(scripts/dory-dev dev-app | tail -n 1)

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
