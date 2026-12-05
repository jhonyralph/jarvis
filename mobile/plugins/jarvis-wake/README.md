# jarvis-wake (custom Capacitor plugin) - Portuguese Jarvis trigger

Detects the bare **"Jarvis"** trigger in Portuguese. A browser PWA cannot keep a microphone listener
alive in the background, so its implementation is a no-op. Android uses the system
`SpeechRecognizer` in `pt-BR`; `foreground` is owned by the open app and `background` uses a
foreground microphone service. iOS is still pending.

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

2. In the APK, abra Configurações → Voz → Escuta do APK Android e escolha:
   - **Desativada** — nenhum listener nativo;
   - **App aberto** — escuta somente enquanto o app está ativo;
   - **Segundo plano** — usa um foreground service, inclusive com o app minimizado/tela bloqueada
     quando o Android e as políticas de bateria permitirem.

The native engine asks the Android speech service for `pt-BR` recognition and accepts only a first
token equivalent to `Jarvis` (`Jarvis`, `Javis`, `Jervis`, etc.). “Hey Jarvis” is intentionally not
the configured phrase. No paid wake-word provider or ONNX asset is required.

## Native implementation spec

**Android:** implemented with a foreground service (`FOREGROUND_SERVICE` +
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

**Bridge to the voice pipeline:** on detection the plugin only fires the `wake` JS event. The existing
Jarvis client starts the Realtime/WebRTC session and routes `jarvis_request` tool calls through the
Hub, preserving tasks, history and approvals. If the WebView cannot open WebRTC, the explicit local
recording fallback remains available from the microphone button.

**Test on device:** verify each mode separately; in background mode, lock the screen, say “Jarvis”,
unlock if the Android version requires it, and confirm the Realtime session starts. Also verify the
foreground-service notification, battery policy, and the Android speech recognizer language.
