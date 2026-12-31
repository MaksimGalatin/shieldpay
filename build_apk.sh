#!/usr/bin/env bash
# Локальная сборка APK: JDK 17 и Android SDK из E:\_tools (поставлены по «да» Папы 15.12.2026).
set -e
export JAVA_HOME="E:\\_tools\\jdk17" ANDROID_HOME="E:\\_tools\\android-sdk" ANDROID_SDK_ROOT="E:\\_tools\\android-sdk"
export PATH="/e/_tools/jdk17/bin:/e/_tools/android-sdk/platform-tools:$PATH"
cd /e/sp
CI=1 npx expo prebuild -p android --no-install --clean 2>&1 | tail -5
cd android
./gradlew.bat assembleRelease --no-daemon -q 2>&1 | tail -25
ls -la app/build/outputs/apk/release/ 2>&1
