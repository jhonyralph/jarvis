# jarvis-wake (custom Capacitor plugin) — Android foreground trigger

This plugin is active in the Android app for **foreground-only** wake. While the APK is visible, the
local OpenWakeWord engine detects the **"Jarvis"** trigger through a continuous `AudioRecord`
stream. After detection, the WebView opens the native GPT Live path through a short-lived Hub ticket;
`JarvisLive` owns the conversation microphone and WebRTC media. The Hub remains the voice gateway,
Runner selector and execution coordinator.

The APK never receives an OpenAI API key. The native Live plugin receives only an ephemeral ticket and
uses WebRTC for the active conversation; it is not the legacy WebView recorder. When the app is
minimized or the phone is locked, the web lifecycle stops the native wake listener; background/screen-
locked **wake** is not part of the active client behavior. The browser PWA path is a no-op, and iOS
still needs a native implementation.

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

2. Open the APK, authenticate against the Hub, and keep the app visible.
3. In **Configuração → Voz**, select **Jarvis (app aberto)**. Then open **Teste sua voz → Dispositivos da escuta**,
   select the Android device, tap **Autorizar dispositivo**, **Usar este listener**, and **Ativar escuta**.
   The Hub sends a lease only after this explicit ownership step; only then does the APK request microphone
   permission. Grant it when Android asks. Say **"Jarvis"**, wait for the GPT Live indicator, and speak
   naturally. The APK does not intentionally play a cue while the wake listener stays armed; the Live
   conversation is routed through the Hub to the currently selected Runner. If the installed APK lacks
   `JarvisLive`, it must show an explicit Live-unavailable error rather than silently opening the
   legacy recorder.
4. Minimize or lock the phone to stop the listener. Reopen the app to start it again when the mode is
   still enabled. The microphone button remains available as explicit push-to-talk.

The PC and Android use the same canonical trigger, **Jarvis**. The current Android asset is the native
`jarvis.onnx` model; old saved phrases are migrated to Jarvis instead of being treated as another
supported trigger.

## Sending a listening diagnostic

If the listener still appears to turn on and off or produces a repeated sound, use the bounded native
diagnostic report instead of recording a conversation:

1. In **Configuração → Voz**, tap **Limpar log**.
2. Reproduce the problem once while the app is visible.
3. Tap **Enviar log da escuta** and share the report through the Android share sheet.

The report contains timestamps, lifecycle/state transitions, detector state, microphone handoff
milestones and durations. It does not contain audio, recognized phrases or command text, and it keeps
only the latest 240 events. Share the resulting text here so the failing transition can be identified.

## Native implementation spec

The Android implementation uses a foreground service (`FOREGROUND_SERVICE` +
`FOREGROUND_SERVICE_MICROPHONE`) and `RECORD_AUDIO` so the local OpenWakeWord engine can keep one
continuous `AudioRecord` stream while the app is visible. It loads the `jarvis.onnx` model and
does not send pre-trigger audio to the Hub or OpenAI. The web client starts it with
`mode: "foreground"` after authentication and stops it on the Capacitor `appStateChange` event when
the app is no longer active. Android may show the service notification while the listener is active;
this is expected and makes microphone use visible. The native contract accepts only this foreground
mode; background/screen-locked listening is rejected rather than being kept as a compatibility path.

On detection, the service releases `AudioRecord` and emits the retained `wake` event to the JS bridge.
The web client asks the Hub for a one-shot Live ticket and starts `JarvisLive`; the native plugin then
owns the conversation microphone/WebRTC media and resumes the detector after Live stops. The legacy
WebView recorder remains available only for the explicit **Ditado · preencher texto** mode.

**iOS:**
- Background audio is heavily restricted. Use the **Audio** background mode (`UIBackgroundModes`) with
  an active `AVAudioSession` (`.record`/`.playAndRecord`); expect Apple review questions and real
  battery/permission caveats. Capture via `AVAudioEngine`, feed the engine, emit `wake`.
- `NSMicrophoneUsageDescription` in Info.plist.

The browser PWA implementation is a no-op. The active Android bridge fires a `wake` JS event and the
web client turns it into a native GPT Live start through the Hub; it does not create a second backend
voice gateway.
