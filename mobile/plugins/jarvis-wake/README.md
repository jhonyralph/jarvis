# jarvis-wake (custom Capacitor plugin) - legacy Android trigger

This plugin is retained as legacy code, but it is **not started by the current app**. VOZ-02 has one
voice ingress: the Hub machine's desktop listener. Android is a manual client (text or push-to-talk)
and must not keep a microphone listener or a permanent Realtime session.

The implementation below documents the old native capability for maintenance and possible future
reintroduction behind a new approved design. It is not part of the active VOZ-02 runtime.

The old implementation detects the bare **"Jarvis"** trigger in Portuguese. The browser PWA path is
a no-op, and the active Android app deliberately does not start this listener. iOS is still pending.

The Android implementation lives under `mobile/android/app/src/main/java/chat/jarvis/app/` because it
is registered directly in the Capacitor shell.

The generic APK first opens a local launcher and then loads the Hub URL chosen by the user. The
launcher registers that exact origin with the native shell before navigating, so the Capacitor bridge
and these native controls remain available on the Hub without being injected into unrelated links.

## Android setup

1. Build/install the APK:

   ```powershell
   npm --prefix mobile run android:debug
   ```

2. The active APK configuration intentionally keeps the native listener disabled. Use the Hub
   machine for the always-on trigger and use the Android microphone only for an explicit manual action.

## Native implementation spec

**Legacy Android implementation:** implemented with a foreground service (`FOREGROUND_SERVICE` +
`FOREGROUND_SERVICE_MICROPHONE`) and `RECORD_AUDIO`. On detection the service brings `MainActivity`
forward and emits the retained `wake` event to the JS bridge. The web client then opens the same
Realtime/WebRTC conversation used in the browser. Android may stop or throttle background speech
services unless the user allows microphone and battery access; the notification is intentionally
permanent while the background mode is selected.

**iOS:**
- Background audio is heavily restricted. Use the **Audio** background mode (`UIBackgroundModes`) with
  an active `AVAudioSession` (`.record`/`.playAndRecord`); expect Apple review questions and real
  battery/permission caveats. Capture via `AVAudioEngine`, feed the engine, emit `wake`.
- `NSMicrophoneUsageDescription` in Info.plist.

**Legacy bridge:** the old implementation fired a `wake` JS event and opened a Realtime/WebRTC
session. The active client no longer consumes this as a voice ingress; manual Android capture goes
through the Hub's normal push-to-talk path.
