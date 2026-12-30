---
name: dory-dev-android
description: Use only when changing mobile/ or its native bridge; for the interface at phone width use dory-dev at 412×915.
---

# Dory dev Android

Use this skill only when changing `mobile/` or the native bridge. To check the web interface at phone width, use `dory-dev` at 412×915 instead.

## Requirements

KVM access, `emulator`, the system image `system-images;android-36;google_apis;x86_64`, JDK 21 and about 5 GB free. If `android` reports something missing, tell the user; do not install it.

## Start

Call `start_service` with command `scripts/dory-dev run --android --seed demo`. Then wait for the instance:

```sh
scripts/dory-dev status --wait
```

Build and open Dory Prueba (`net.dorlab.dory.prueba`) on this worktree's emulator:

```sh
scripts/dory-dev android
```

The JSON output has `serial`. The app pairs with the instance and opens it by itself. The web view forwards to Vite (there is no `web-build`). On a device, `mobile/www` changes reach the external screen of Dory Prueba without reinstalling when it was opened from Dory Dev; the emulator needs a new build.

## Act

Use `device_*` tools with that `serial` to look at, tap and type in the emulator.

## Diagnose

```sh
scripts/dory-dev logs android
scripts/dory-dev logs emulator
```

Use `scripts/dory-dev android --build-only` to leave only the APK in the cache.

## Limits

- At most two emulators at once, one per instance.
- Use only the `dory_dev_1` and `dory_dev_2` AVDs; never another AVD or the user's phone.
- Run `scripts/dory-dev stop` when finished.
