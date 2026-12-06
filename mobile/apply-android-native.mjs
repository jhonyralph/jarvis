import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const android = join(here, "android");
const app = join(android, "app");
const main = join(app, "src", "main");
const assetsDir = join(main, "assets");
const javaDir = join(main, "java", "chat", "jarvis", "app");
const androidVersionCode = process.env.JARVIS_ANDROID_VERSION_CODE?.trim() || "";
const androidVersionName = process.env.JARVIS_ANDROID_VERSION_NAME?.trim() || "";
const androidSigningRequired = process.env.JARVIS_ANDROID_SIGNING_REQUIRED === "true";
const androidSigningEnv = {
  path: process.env.JARVIS_ANDROID_KEYSTORE_PATH || "",
  storePassword: process.env.JARVIS_ANDROID_KEYSTORE_PASSWORD || "",
  alias: process.env.JARVIS_ANDROID_KEY_ALIAS || "",
  keyPassword: process.env.JARVIS_ANDROID_KEY_PASSWORD || "",
};

if (androidVersionCode && (!/^\d+$/.test(androidVersionCode) || Number(androidVersionCode) < 1 || Number(androidVersionCode) > 2147483647)) {
  throw new Error(`Invalid JARVIS_ANDROID_VERSION_CODE: ${androidVersionCode}`);
}
if (androidVersionName && !/^[0-9A-Za-z][0-9A-Za-z.+_-]*$/.test(androidVersionName)) {
  throw new Error(`Invalid JARVIS_ANDROID_VERSION_NAME: ${androidVersionName}`);
}
if (androidSigningRequired && (Object.values(androidSigningEnv).some((value) => !value) || !existsSync(androidSigningEnv.path))) {
  throw new Error("Android release signing is required, but the keystore environment is incomplete");
}

// The Android trigger is deliberately not backed by the old `hey_jarvis.onnx` asset. The native
// service uses Android's Portuguese SpeechRecognizer and accepts only the bare word Jarvis, so a
// stale Hey Jarvis model cannot silently remain active in a newly generated APK.
const wakeAssets = [];

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (current !== text) writeFileSync(path, text);
}

function remove(path) {
  if (existsSync(path)) unlinkSync(path);
}

function patch(path, fn) {
  const before = readFileSync(path, "utf8");
  const after = fn(before);
  if (after !== before) writeFileSync(path, after);
}

function insertBefore(text, marker, chunk) {
  if (text.includes(chunk.trim())) return text;
  return text.replace(marker, `${chunk}\n${marker}`);
}

function insertAfter(text, marker, chunk) {
  if (text.includes(chunk.trim())) return text;
  return text.replace(marker, `${marker}\n${chunk}`);
}

function removeLineContaining(text, needle) {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.includes(needle))
    .join("\n");
}

async function downloadWakeAssets() {
  mkdirSync(assetsDir, { recursive: true });
  for (const asset of wakeAssets) {
    const target = join(assetsDir, asset.name);
    if (existsSync(target)) continue;

    console.log(`[android-native] downloading ${asset.name}`);
    const response = await fetch(asset.url, {
      headers: { "User-Agent": "jarvis-android-build" },
    });
    if (!response.ok) {
      throw new Error(`Failed to download ${asset.name}: HTTP ${response.status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 1024) {
      throw new Error(`Downloaded ${asset.name} is unexpectedly small (${buffer.length} bytes)`);
    }
    writeFileSync(target, buffer);
  }
}

if (!existsSync(android)) {
  console.warn("[android-native] mobile/android not found; run npx cap add android first.");
  process.exit(0);
}

await downloadWakeAssets();

write(join(javaDir, "JarvisWakeEvents.java"), `package chat.jarvis.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

final class JarvisWakeEvents {
    static final String ACTION_WAKE = "chat.jarvis.app.JARVIS_WAKE_DETECTED";
    static final String ACTION_STATUS = "chat.jarvis.app.JARVIS_WAKE_STATUS";
    static final String ACTION_STOP = "chat.jarvis.app.JARVIS_WAKE_STOP";
    static final String PREFS = "jarvis_wake";
    static final String PREF_DIAGNOSTICS = "diagnostics";
    static final String PREF_LAST_WAKE_AT = "lastWakeAt";
    static final String PREF_LAST_HEARD = "lastHeard";
    static final String PREF_LAST_COMMAND = "lastCommand";
    static final String PREF_HUB_ORIGIN = "hubOrigin";
    static final String EXTRA_AT = "at";
    static final String EXTRA_HEARD = "heard";
    static final String EXTRA_COMMAND = "command";
    static final String EXTRA_RUNNING = "running";
    static final String EXTRA_ERROR = "error";
    static final String EXTRA_MODE = "mode";

    private static final String TAG = "JarvisWakeDiag";
    private static final int MAX_DIAGNOSTIC_LINES = 240;

    private JarvisWakeEvents() {}

    static synchronized void record(Context context, String component, String event, String detail) {
        if (context == null) {
            return;
        }
        String line = System.currentTimeMillis()
            + "|" + clean(component, 32)
            + "|" + clean(event, 64)
            + "|" + clean(detail, 220);
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String previous = prefs.getString(PREF_DIAGNOSTICS, "");
            String[] lines = previous.isEmpty() ? new String[0] : previous.split("\\n");
            StringBuilder next = new StringBuilder();
            int first = Math.max(0, lines.length - (MAX_DIAGNOSTIC_LINES - 1));
            for (int i = first; i < lines.length; i++) {
                if (next.length() > 0) next.append('\\n');
                next.append(lines[i]);
            }
            if (next.length() > 0) next.append('\\n');
            next.append(line);
            prefs.edit().putString(PREF_DIAGNOSTICS, next.toString()).apply();
        } catch (Exception ignored) {
            // Diagnostics must never affect microphone control.
        }
        try {
            Log.i(TAG, line);
        } catch (Exception ignored) {}
    }

    static synchronized String diagnostics(Context context) {
        if (context == null) {
            return "Jarvis wake diagnostic v1";
        }
        StringBuilder report = new StringBuilder();
        report.append("Jarvis wake diagnostic v1").append(System.lineSeparator());
        report.append("package=").append(context.getPackageName()).append(System.lineSeparator());
        report.append("android_sdk=").append(Build.VERSION.SDK_INT).append(System.lineSeparator());
        report.append("device=").append(clean(Build.MANUFACTURER + " " + Build.MODEL, 100)).append(System.lineSeparator());
        report.append("events (epoch_ms|component|event|detail)").append(System.lineSeparator());
        String events = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(PREF_DIAGNOSTICS, "");
        report.append(events.isEmpty() ? "(no events)" : events);
        report.append(System.lineSeparator());
        return report.toString();
    }

    static synchronized void clearDiagnostics(Context context) {
        if (context == null) {
            return;
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().remove(PREF_DIAGNOSTICS).apply();
    }

    private static String clean(String value, int max) {
        String result = value == null ? "" : value
            .replace('\\n', ' ')
            .replace('\\r', ' ')
            .replace('|', '/');
        result = result.trim();
        return result.length() > max ? result.substring(0, max) : result;
    }
}
`);

remove(join(javaDir, "JarvisWakeService.java"));
write(join(javaDir, "JarvisWakeService.kt"), `package chat.jarvis.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.app.NotificationCompat
import java.text.Normalizer
import java.util.Locale

class JarvisWakeService : Service() {
    companion object {
        const val ACTION_START = "chat.jarvis.app.JARVIS_WAKE_START"
        const val EXTRA_KEYWORD = "keyword"
        const val EXTRA_MODE = "mode"

        private const val NOTIFICATION_ID = 4217
        // A channel keeps its sound settings across app updates. The v2 id makes an
        // older noisy channel impossible to reuse after upgrading the APK.
        private const val CHANNEL_ID = "jarvis_wake_silent_v2"
        private const val DEFAULT_KEYWORD = "Jarvis"
        private const val DEFAULT_MODE = "foreground"
        private const val SEGMENTED_SESSION_MIN_API = 33
        private const val NO_WAKE_RESTART_DELAY_MS = 1_200L
        private const val RECOGNIZER_ERROR_RESTART_DELAY_MS = 1_800L
        private const val START_EXCEPTION_RESTART_DELAY_MS = 2_500L
    }

    private val handler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var restart: Runnable? = null
    private var running = false
    private var mode = DEFAULT_MODE
    private var triggered = false
    private var lastError = ""
    private var speechStartedAt = 0L
    private var lastPartialAt = 0L
    private var listening = false
    private var segmentedSession = false

    private fun diag(event: String, detail: String = "") {
        JarvisWakeEvents.record(this, "service", event, detail)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: ""
        diag("service_start", "action=" + action + ";startId=" + startId)
        if (JarvisWakeEvents.ACTION_STOP == action) {
            diag("stop_requested", "source=service_intent")
            stopWake("")
            stopSelf()
            return START_NOT_STICKY
        }

        return try {
            mode = normalizeMode(intent?.getStringExtra(EXTRA_MODE))
            diag("service_mode", "mode=" + mode)
            startForeground(NOTIFICATION_ID, notification("Escutando Jarvis · $mode"))
            startWake(intent)
            // Foreground mode belongs to the visible WebView. Do not resurrect it after
            // the app process is gone; only the legacy compatibility mode is sticky.
            if (mode == "background") START_STICKY else START_NOT_STICKY
        } catch (ex: Exception) {
            lastError = ex.message ?: ex.toString()
            diag("service_start_failed", "type=" + ex.javaClass.simpleName)
            broadcastStatus(false, lastError)
            stopWake(lastError)
            stopSelf()
            START_NOT_STICKY
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        diag("service_destroy", "")
        stopWake(lastError)
        super.onDestroy()
    }

    private fun startWake(intent: Intent?) {
        if (recognizer != null) {
            diag("start_ignored", "recognizer=already_created")
            broadcastStatus(true, "")
            return
        }

        val requestedKeyword = intent?.getStringExtra(EXTRA_KEYWORD)?.trim().orEmpty()
        if (requestedKeyword.isNotEmpty() && !requestedKeyword.equals("jarvis", ignoreCase = true) && !requestedKeyword.equals("hey_jarvis", ignoreCase = true)) {
            throw IllegalArgumentException("O único gatilho do APK é Jarvis")
        }
        if (!SpeechRecognizer.isRecognitionAvailable(applicationContext)) {
            diag("recognizer_unavailable", "")
            throw IllegalStateException("O Android não disponibilizou reconhecimento de fala em português neste aparelho")
        }
        diag("recognizer_create", "")
        recognizer = SpeechRecognizer.createSpeechRecognizer(applicationContext)
        recognizer?.setRecognitionListener(listener)
        running = true
        lastError = ""
        diag("listener_armed", "mode=" + mode + ";segmentedApi=" + (Build.VERSION.SDK_INT >= SEGMENTED_SESSION_MIN_API))
        startListening()
        broadcastStatus(true, "")
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {
            lastError = ""
            diag("ready_for_speech", "")
            broadcastStatus(true, "")
        }
        override fun onBeginningOfSpeech() {
            speechStartedAt = SystemClock.elapsedRealtime()
            diag("beginning_of_speech", "")
        }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        // In one-shot mode Android only permits another startListening call after
        // onResults or onError. In segmented mode, onEndOfSpeech is only a boundary
        // inside the same recognizer session; restarting there would reintroduce the
        // microphone flicker this service is trying to avoid.
        override fun onEndOfSpeech() {
            val duration = if (speechStartedAt > 0L) SystemClock.elapsedRealtime() - speechStartedAt else -1L
            diag("end_of_speech", "durationMs=" + duration)
            speechStartedAt = 0L
        }
        override fun onError(error: Int) {
            diag("recognizer_error", "code=" + error + ";running=" + running + ";triggered=" + triggered)
            // Cancelling/destroying the recognizer after a wake can still deliver a
            // terminal callback. Never re-open the microphone after the service has
            // been stopped for the voice turn.
            if (!running || triggered) return
            listening = false
            segmentedSession = false
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                lastError = "Permissão de microfone não concedida pelo Android."
                broadcastStatus(false, lastError)
                stopWake(lastError)
                stopSelf()
                return
            }
            lastError = recognizerError(error).orEmpty()
            if (lastError.isNotEmpty()) {
                broadcastStatus(running, lastError)
            } else {
                // ERROR_NO_MATCH (7) and ERROR_SPEECH_TIMEOUT (6) are normal ends
                // for a wake-word recognizer. They are not a UI/service state change.
                diag("recognizer_normal_end", "code=" + error)
            }
            scheduleRestart(RECOGNIZER_ERROR_RESTART_DELAY_MS, "recognizer_error")
        }
        override fun onEvent(eventType: Int, params: Bundle?) {}

        override fun onSegmentResults(results: Bundle) {
            if (!running || triggered) return
            handleRecognitionResults(results, false, "segment_results")
        }

        override fun onEndOfSegmentedSession() {
            if (!running || triggered) return
            listening = false
            segmentedSession = false
            diag("segmented_session_end", "")
            scheduleRestart(RECOGNIZER_ERROR_RESTART_DELAY_MS, "segmented_session_end")
        }

        override fun onPartialResults(results: Bundle?) {
            val now = SystemClock.elapsedRealtime()
            if (now - lastPartialAt >= 750L) {
                lastPartialAt = now
                diag("partial_results", "hypotheses=" + hypothesisCount(results))
            }
            // Do not wake from partial hypotheses. Android may revise a partial from
            // ordinary Portuguese into a different phrase, and firing here used to
            // create false wakes plus a cue every time the recognizer restarted.
        }

        override fun onResults(results: Bundle?) {
            if (!running || triggered) return
            listening = false
            if (segmentedSession) {
                // A provider that ignores EXTRA_SEGMENTED_SESSION falls back to the
                // ordinary one-shot callback. Keep the fact visible in the report and
                // use the safe one-shot retry path from this point onward.
                segmentedSession = false
                diag("segmented_session_fallback", "callback=onResults")
            }
            handleRecognitionResults(results, true, "final_results")
        }
    }

    private fun handleRecognitionResults(results: Bundle?, terminal: Boolean, event: String) {
        if (!running || triggered) return
        val heard = recognitionText(results)
        val command = wakeCommand(heard)
        diag(event, "chars=" + heard.length + ";wake=" + (command != null))
        if (command != null) {
            triggered = true
            finishAfterWake(heard, command)
            return
        }
        // A segmented result is not a terminal callback. The same recognizer remains
        // open and will deliver the next segment without any start/stop sound.
        if (terminal) scheduleRestart(NO_WAKE_RESTART_DELAY_MS, "no_wake_result")
    }

    private fun startListening() {
        if (!running || triggered) return
        if (listening) {
            diag("start_ignored", "recognizer=listening")
            return
        }
        diag("start_listening_requested", "")
        val requestSegmentedSession = Build.VERSION.SDK_INT >= SEGMENTED_SESSION_MIN_API
        segmentedSession = requestSegmentedSession
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR")
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "pt-BR")
            putExtra(RecognizerIntent.EXTRA_ONLY_RETURN_LANGUAGE_PREFERENCE, false)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            // Only the first hypothesis is authoritative. Joining all alternatives
            // made a stray "Jarvis" in hypothesis #2 activate an unrelated phrase.
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 250L)
            // Keep one utterance open long enough for natural phrases such as
            // "ei, Charvis"; a very short window drops the wake word before the
            // Android recognizer returns its result and causes needless restarts.
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1_200L)
            if (requestSegmentedSession) {
                // Android 13+ can keep one recognizer session alive and deliver
                // utterances through onSegmentResults instead of reopening the
                // microphone after every ordinary phrase.
                putExtra(
                    RecognizerIntent.EXTRA_SEGMENTED_SESSION,
                    RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS
                )
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
            }
        }
        try {
            recognizer?.startListening(intent)
            listening = true
            diag("start_listening_called", "segmented=" + requestSegmentedSession)
        } catch (ex: Exception) {
            listening = false
            segmentedSession = false
            lastError = ex.message ?: ex.toString()
            diag("start_listening_failed", "type=" + ex.javaClass.simpleName)
            broadcastStatus(running, lastError)
            scheduleRestart(START_EXCEPTION_RESTART_DELAY_MS, "start_exception")
        }
    }

    private fun recognizerError(error: Int): String? {
        return when (error) {
            SpeechRecognizer.ERROR_NO_MATCH,
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> null
            SpeechRecognizer.ERROR_AUDIO -> "O Android não conseguiu abrir o microfone."
            SpeechRecognizer.ERROR_NETWORK,
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "O reconhecimento de fala do Android está sem rede; tentando novamente."
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "O reconhecedor de fala do Android está ocupado; tentando novamente."
            SpeechRecognizer.ERROR_SERVER -> "O serviço de reconhecimento do Android falhou; tentando novamente."
            else -> "O reconhecedor Android está reiniciando (código $error)."
        }
    }

    private fun scheduleRestart(delayMs: Long, reason: String) {
        if (!running || triggered) return
        if (restart != null) {
            diag("restart_ignored", "pending=true;reason=" + reason)
            return
        }
        diag("restart_scheduled", "delayMs=" + delayMs + ";reason=" + reason)
        val next = Runnable {
            restart = null
            diag("restart_fired", "reason=" + reason)
            if (running && !triggered) startListening()
        }
        restart = next
        handler.postDelayed(next, delayMs)
    }

    private fun recognitionText(results: Bundle?): String {
        val values = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return ""
        return values.firstOrNull()?.trim().orEmpty()
    }

    private fun hypothesisCount(results: Bundle?): Int {
        return results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.size ?: 0
    }

    /**
     * Returns the text after the canonical wake word, or null when this is not a
     * wake phrase. The Android recognizer is only the wake edge; the WebView sends
     * a phrase after the cue through the Hub's Portuguese STT path. If the user
     * says the request in the same utterance, carrying the suffix avoids throwing
     * it away when the native recognizer releases the microphone.
     */
    private fun wakeCommand(value: String): String? {
        val rawTokens = value.trim().split(Regex("\\\\s+")).filter { it.isNotBlank() }
        if (rawTokens.isEmpty()) return null
        val wakeWords = setOf("jarvis", "javis", "jervis", "djarvis", "charvis", "jarves")
        val normalized = rawTokens.map { token ->
            Normalizer.normalize(token, Normalizer.Form.NFD)
                .replace("\\\\p{InCombiningDiacriticalMarks}+".toRegex(), "")
                .lowercase(Locale.ROOT)
                .replace(Regex("[^a-z0-9]"), "")
        }
        val fillers = setOf("ei", "oi", "alo", "ola")
        val index = normalized.indexOfFirst { token -> token in wakeWords }
        if (index < 0 || index > 1 || (index == 1 && normalized.first() !in fillers)) return null
        return rawTokens.drop(index + 1).joinToString(" ")
            .replace(Regex("^[,;:!?\\\\-\\\\s]+"), "")
            .trim()
    }

    private fun onWakeDetected(heard: String, command: String) {
        val at = System.currentTimeMillis()
        diag("wake_detected", "heardChars=" + heard.length + ";commandChars=" + command.length)
        val prefs = getSharedPreferences(JarvisWakeEvents.PREFS, MODE_PRIVATE)
        prefs.edit()
            .putLong(JarvisWakeEvents.PREF_LAST_WAKE_AT, at)
            .putString(JarvisWakeEvents.PREF_LAST_HEARD, heard.take(500))
            .putString(JarvisWakeEvents.PREF_LAST_COMMAND, command.take(500))
            .apply()

        val wake = Intent(JarvisWakeEvents.ACTION_WAKE).setPackage(packageName)
        wake.putExtra(JarvisWakeEvents.EXTRA_AT, at)
        wake.putExtra(JarvisWakeEvents.EXTRA_HEARD, heard.take(500))
        wake.putExtra(JarvisWakeEvents.EXTRA_COMMAND, command.take(500))
        sendBroadcast(wake)

        val open = Intent(this, MainActivity::class.java)
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        open.putExtra(JarvisWakeEvents.EXTRA_AT, at)
        open.putExtra(JarvisWakeEvents.EXTRA_HEARD, heard.take(500))
        open.putExtra(JarvisWakeEvents.EXTRA_COMMAND, command.take(500))
        startActivity(open)
    }

    private fun finishAfterWake(heard: String, command: String) {
        diag("stop_after_wake", "")
        onWakeDetected(heard, command)
        // The wake recognizer must release the audio input before the WebView
        // opens the Realtime/WebRTC microphone. The web client will arm this
        // service again after that voice session ends.
        stopWake("")
        stopSelf()
    }

    private fun stopWake(error: String) {
        val wasActive = running || recognizer != null || restart != null
        if (wasActive) diag("stop_wake", "error=" + error.isNotBlank())
        running = false
        listening = false
        segmentedSession = false
        restart?.let { handler.removeCallbacks(it) }
        restart = null
        recognizer?.cancel()
        recognizer?.destroy()
        recognizer = null
        triggered = false
        if (wasActive) broadcastStatus(false, error)
    }

    private fun broadcastStatus(running: Boolean, error: String?) {
        diag("status_broadcast", "running=" + running + ";error=" + (!error.isNullOrBlank()) + ";mode=" + mode)
        val status = Intent(JarvisWakeEvents.ACTION_STATUS).setPackage(packageName)
        status.putExtra(JarvisWakeEvents.EXTRA_RUNNING, running)
        status.putExtra(JarvisWakeEvents.EXTRA_ERROR, error ?: "")
        status.putExtra(JarvisWakeEvents.EXTRA_MODE, mode)
        sendBroadcast(status)
    }

    private fun normalizeMode(value: String?): String {
        return when (value?.lowercase(Locale.ROOT)) {
            "background" -> "background"
            "disabled" -> "disabled"
            else -> DEFAULT_MODE
        }
    }

    private fun notification(text: String): Notification {
        ensureChannel()
        val open = Intent(this, MainActivity::class.java)
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stop = Intent(this, JarvisWakeService::class.java).setAction(JarvisWakeEvents.ACTION_STOP)
        val stopIntent = PendingIntent.getService(
            this,
            1,
            stop,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Jarvis")
            .setContentText(text)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(0, "Parar", stopIntent)
            .build()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return
        }
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) {
            return
        }
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Jarvis wake word",
            NotificationManager.IMPORTANCE_LOW
        )
        channel.description = "Mantem o microfone escutando a palavra de ativacao do Jarvis."
        channel.setSound(null, null)
        channel.enableVibration(false)
        channel.setShowBadge(false)
        manager.createNotificationChannel(channel)
    }
}
`);

write(join(javaDir, "JarvisWakePlugin.java"), `package chat.jarvis.app;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.net.Uri;
import android.speech.SpeechRecognizer;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "JarvisWake",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone")
    }
)
public class JarvisWakePlugin extends Plugin {
    private BroadcastReceiver receiver;
    private boolean running = false;
    private String lastError = "";
    private String mode = "foreground";

    @Override
    public void load() {
        JarvisWakeEvents.record(getContext(), "plugin", "plugin_load", "");
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) {
                    return;
                }
                String action = intent.getAction();
                if (JarvisWakeEvents.ACTION_WAKE.equals(action)) {
                    notifyWake(
                        intent.getLongExtra(JarvisWakeEvents.EXTRA_AT, System.currentTimeMillis()),
                        intent.getStringExtra(JarvisWakeEvents.EXTRA_HEARD),
                        intent.getStringExtra(JarvisWakeEvents.EXTRA_COMMAND)
                    );
                } else if (JarvisWakeEvents.ACTION_STATUS.equals(action)) {
                    running = intent.getBooleanExtra(JarvisWakeEvents.EXTRA_RUNNING, false);
                    lastError = intent.getStringExtra(JarvisWakeEvents.EXTRA_ERROR);
                    if (lastError == null) {
                        lastError = "";
                    }
                    String nextMode = intent.getStringExtra(JarvisWakeEvents.EXTRA_MODE);
                    if (nextMode != null && !nextMode.isEmpty()) {
                        mode = nextMode;
                    }
                    notifyWakeStatus();
                }
            }
        };
        IntentFilter filter = new IntentFilter();
        filter.addAction(JarvisWakeEvents.ACTION_WAKE);
        filter.addAction(JarvisWakeEvents.ACTION_STATUS);
        ContextCompat.registerReceiver(
            getContext(),
            receiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
        emitPendingWake();
        notifyWakeStatus();
    }

    @Override
    protected void handleOnDestroy() {
        JarvisWakeEvents.record(getContext(), "plugin", "plugin_destroy", "");
        if (receiver != null) {
            try {
                getContext().unregisterReceiver(receiver);
            } catch (Exception ignored) {}
            receiver = null;
        }
    }

    @PluginMethod
    public void isSupported(PluginCall call) {
        call.resolve(baseStatus());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(baseStatus());
    }

    @PluginMethod
    public void diagnostics(PluginCall call) {
        JSObject result = new JSObject();
        result.put("text", JarvisWakeEvents.diagnostics(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void clearDiagnostics(PluginCall call) {
        JarvisWakeEvents.clearDiagnostics(getContext());
        call.resolve();
    }

    @PluginMethod
    public void recordDiagnostic(PluginCall call) {
        String event = call.getString("event", "web_event");
        String detail = call.getString("detail", "");
        JarvisWakeEvents.record(getContext(), "web", event, detail);
        call.resolve();
    }

    @PluginMethod
    public void setHubOrigin(PluginCall call) {
        String raw = call.getString("url", "");
        Uri uri = Uri.parse(raw == null ? "" : raw.trim());
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(java.util.Locale.ROOT);
        String host = uri.getHost();
        if (!("http".equals(scheme) || "https".equals(scheme)) || host == null || host.trim().isEmpty()
                || (uri.getPath() != null && !uri.getPath().isEmpty() && !"/".equals(uri.getPath()))
                || uri.getQuery() != null || uri.getFragment() != null) {
            call.reject("Endereço do Hub inválido.");
            return;
        }
        String authority = host;
        if (host.indexOf(':') >= 0 && !host.startsWith("[")) authority = "[" + host + "]";
        if (uri.getPort() >= 0) authority += ":" + uri.getPort();
        String origin = scheme + "://" + authority;
        getContext().getSharedPreferences(JarvisWakeEvents.PREFS, Context.MODE_PRIVATE)
                .edit().putString(JarvisWakeEvents.PREF_HUB_ORIGIN, origin).apply();
        if (getActivity() instanceof MainActivity) {
            ((MainActivity) getActivity()).allowHubOrigin(origin, () -> call.resolve());
        } else {
            call.resolve();
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        JarvisWakeEvents.record(getContext(), "plugin", "start_requested", "");
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            lastError = "microphone_permission_required";
            notifyWakeStatus();
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            lastError = "Permissão de microfone negada. Abra as configurações do Android para permitir o microfone.";
            notifyWakeStatus();
            call.reject("Permissao de microfone negada.");
            return;
        }
        startService(call);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        JarvisWakeEvents.record(getContext(), "plugin", "stop_requested", "");
        Intent intent = new Intent(getContext(), JarvisWakeService.class).setAction(JarvisWakeEvents.ACTION_STOP);
        getContext().startService(intent);
        running = false;
        lastError = "";
        call.resolve(baseStatus());
        notifyWakeStatus();
    }

    private void startService(PluginCall call) {
        String keyword = call.getString("keyword", "jarvis");
        JarvisWakeEvents.record(getContext(), "plugin", "start_service", "mode=" + call.getString("mode", "foreground"));
        if (keyword != null && !keyword.trim().isEmpty()
                && !"jarvis".equalsIgnoreCase(keyword.trim())
                && !"hey_jarvis".equalsIgnoreCase(keyword.trim())) {
            call.reject("O único gatilho do APK é Jarvis.");
            return;
        }
        String requestedMode = call.getString("mode", "foreground");
        if (!"foreground".equals(requestedMode) && !"background".equals(requestedMode)) {
            call.reject("Modo Android inválido. Use app aberto ou segundo plano.");
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("Este aparelho não disponibilizou reconhecimento de fala em português.");
            return;
        }
        Intent intent = new Intent(getContext(), JarvisWakeService.class).setAction(JarvisWakeService.ACTION_START);
        intent.putExtra(JarvisWakeService.EXTRA_KEYWORD, keyword);
        intent.putExtra(JarvisWakeService.EXTRA_MODE, requestedMode);
        try {
            mode = requestedMode;
            ContextCompat.startForegroundService(getContext(), intent);
            running = true;
            lastError = "";
            call.resolve(baseStatus());
            notifyWakeStatus();
        } catch (Exception error) {
            running = false;
            lastError = error.getMessage() == null ? error.toString() : error.getMessage();
            JarvisWakeEvents.record(getContext(), "plugin", "start_failed", "type=" + error.getClass().getSimpleName());
            notifyWakeStatus();
            call.reject("Não consegui iniciar o serviço de escuta: " + lastError);
        }
    }

    private JSObject baseStatus() {
        JSObject result = new JSObject();
        result.put("supported", SpeechRecognizer.isRecognitionAvailable(getContext()));
        result.put("running", running);
        PermissionState permission = getPermissionState("microphone");
        result.put("permission", permission == PermissionState.GRANTED ? "granted" : "not_granted");
        result.put("permissionGranted", permission == PermissionState.GRANTED);
        result.put("keyword", "jarvis");
        result.put("phrase", "Jarvis");
        result.put("mode", mode);
        result.put("engine", "android-speech-recognizer-pt-BR");
        if (lastError != null && !lastError.isEmpty()) {
            result.put("error", lastError);
        }
        return result;
    }

    private void notifyWakeStatus() {
        JarvisWakeEvents.record(getContext(), "plugin", "status_event", "running=" + running + ";error=" + (lastError != null && !lastError.isEmpty()) + ";mode=" + mode);
        notifyListeners("status", baseStatus(), true);
    }

    private void notifyWake(long at, String heard, String command) {
        JarvisWakeEvents.record(getContext(), "plugin", "wake_event", "heardChars=" + (heard == null ? 0 : heard.length()) + ";commandChars=" + (command == null ? 0 : command.length()));
        JSObject data = new JSObject();
        data.put("at", at);
        if (heard != null && !heard.isEmpty()) data.put("heard", heard);
        if (command != null && !command.isEmpty()) data.put("command", command);
        notifyListeners("wake", data, true);
    }

    private void emitPendingWake() {
        SharedPreferences prefs = getContext().getSharedPreferences(JarvisWakeEvents.PREFS, Context.MODE_PRIVATE);
        long at = prefs.getLong(JarvisWakeEvents.PREF_LAST_WAKE_AT, 0L);
        if (at <= 0L || System.currentTimeMillis() - at > 30000L) {
            return;
        }
        JarvisWakeEvents.record(getContext(), "plugin", "pending_wake", "ageMs=" + (System.currentTimeMillis() - at));
        String heard = prefs.getString(JarvisWakeEvents.PREF_LAST_HEARD, "");
        String command = prefs.getString(JarvisWakeEvents.PREF_LAST_COMMAND, "");
        prefs.edit()
            .remove(JarvisWakeEvents.PREF_LAST_WAKE_AT)
            .remove(JarvisWakeEvents.PREF_LAST_HEARD)
            .remove(JarvisWakeEvents.PREF_LAST_COMMAND)
            .apply();
        notifyWake(at, heard, command);
    }
}
`);

write(join(javaDir, "MainActivity.java"), `package chat.jarvis.app;

import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebView;
import android.webkit.WebView.HitTestResult;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.json.JSONObject;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.JSExport;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(JarvisWakePlugin.class);
        super.onCreate(savedInstanceState);
        String storedHubOrigin = getSharedPreferences(JarvisWakeEvents.PREFS, MODE_PRIVATE)
                .getString(JarvisWakeEvents.PREF_HUB_ORIGIN, "");
        if (storedHubOrigin != null && !storedHubOrigin.isEmpty()) {
            installRemoteBridge(storedHubOrigin);
        }
        // The UI is loaded from a remote origin (server.url = Hub). A remote page calling
        // navigator.mediaDevices.getUserMedia({audio}) triggers WebChromeClient.onPermissionRequest;
        // Capacitor's default client does not grant it for remote origins, so voice/audio capture is
        // denied even with RECORD_AUDIO held at the OS level. We extend Capacitor's client and grant
        // only audio/video capture, keeping every other Capacitor behavior intact.
        getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    ArrayList<String> grant = new ArrayList<>();
                    for (String resource : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)
                                || PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) {
                            grant.add(resource);
                        }
                    }
                    if (grant.isEmpty()) request.deny();
                    else request.grant(grant.toArray(new String[0]));
                });
            }
        });

        // Some Android WebView/ROM combinations do not expose the default long-press
        // context menu for links loaded from the remote Hub origin. Keep the native
        // behavior for text/images, but provide the essential link actions explicitly.
        WebView webView = getBridge().getWebView();
        webView.setLongClickable(true);
        webView.setOnLongClickListener(view -> {
            HitTestResult hit = ((WebView) view).getHitTestResult();
            String link = hit == null ? null : hit.getExtra();
            if (link == null || link.trim().isEmpty()) return false;
            int type = hit.getType();
            if (type != HitTestResult.ANCHOR_TYPE && type != HitTestResult.SRC_ANCHOR_TYPE
                    && type != HitTestResult.IMAGE_TYPE && type != HitTestResult.SRC_IMAGE_ANCHOR_TYPE) return false;

            final String target = link.trim();
            new AlertDialog.Builder(MainActivity.this)
                    .setItems(new String[] { "Copiar link", "Abrir link" }, (dialog, which) -> {
                        if (which == 0) {
                            ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                            if (clipboard != null) {
                                clipboard.setPrimaryClip(ClipData.newPlainText("link", target));
                                android.widget.Toast.makeText(MainActivity.this, "Link copiado", android.widget.Toast.LENGTH_SHORT).show();
                            }
                        } else if (which == 1) {
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(target)));
                            } catch (Exception ignored) {
                                android.widget.Toast.makeText(MainActivity.this, "Não foi possível abrir o link", android.widget.Toast.LENGTH_SHORT).show();
                            }
                        }
                    })
                    .show();
            return true;
        });
    }

    /**
     * The generic APK starts on the local launcher and then navigates to the user's Hub. Capacitor's
     * document-start injection is scoped to the local origin in that build, so the remote Hub would
     * otherwise lose window.Capacitor and all native-only controls. The launcher calls this only for
     * the normalized Hub origin the user selected; arbitrary links do not receive the native bridge.
     */
    public void allowHubOrigin(String origin, Runnable afterInstall) {
        runOnUiThread(() -> {
            installRemoteBridge(origin);
            if (afterInstall != null) afterInstall.run();
        });
    }

    private void installRemoteBridge(String origin) {
        if (origin == null || origin.trim().isEmpty()
                || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        try {
            String script = externalBridgeScript();
            if (script.isEmpty()) return;
            WebViewCompat.addDocumentStartJavaScript(
                    getBridge().getWebView(),
                    script,
                    Collections.singleton(origin.trim()));
        } catch (Exception ignored) {
            // The launcher still works as a normal remote Hub if this optional bridge is unavailable.
        }
    }

    private String externalBridgeScript() {
        try {
            Bridge bridge = getBridge();
            List<PluginHandle> handles = new ArrayList<>();
            String[] pluginIds = new String[] {
                    "CapacitorCookies", "WebView", "CapacitorHttp", "SystemBars", "App", "Geolocation",
                    "PushNotifications", "Share", "NativeBiometric", "SendIntent", "JarvisContext", "JarvisWake"
            };
            for (String pluginId : pluginIds) {
                PluginHandle handle = bridge.getPlugin(pluginId);
                if (handle != null) handles.add(handle);
            }
            String localUrl = bridge.getServerUrl();
            if (localUrl == null || localUrl.isEmpty()) localUrl = bridge.getScheme() + "://" + bridge.getHost();
            return JSExport.getGlobalJS(this, bridge.getConfig().isLoggingEnabled(), bridge.isDevMode())
                    + "\\nwindow.WEBVIEW_SERVER_URL=" + JSONObject.quote(localUrl) + ";"
                    + "\\n" + JSExport.getBridgeJS(this)
                    + "\\n" + JSExport.getPluginJS(handles)
                    + "\\n" + JSExport.getCordovaJS(this)
                    + "\\n" + JSExport.getCordovaPluginsFileJS(this)
                    + "\\n" + JSExport.getCordovaPluginJS(this);
        } catch (Exception ignored) {
            return "";
        }
    }
}
`);

patch(join(main, "AndroidManifest.xml"), (text) => {
  let out = text;
  out = insertBefore(
    out,
    "    </application>",
    `
        <service
            android:name=".JarvisWakeService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="microphone" />`
  );
  for (const permission of [
    "android.permission.RECORD_AUDIO",
    "android.permission.MODIFY_AUDIO_SETTINGS",
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_MICROPHONE",
    "android.permission.WAKE_LOCK",
  ]) {
    if (!out.includes(permission)) {
      out = out.replace("</manifest>", `    <uses-permission android:name="${permission}" />\n</manifest>`);
    }
  }
  return out;
});

patch(join(android, "build.gradle"), (text) => {
  let out = text;
  const kotlinClasspath = /classpath ['"]org\.jetbrains\.kotlin:kotlin-gradle-plugin:[^'"]+['"]/;
  if (kotlinClasspath.test(out)) {
    out = out.replace(kotlinClasspath, "classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20'");
  } else {
    out = out.replace(
      /classpath 'com\.google\.gms:google-services:[^']+'/,
      `$&\n        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.2.20'`
    );
  }
  return out;
});

// Pin the Kotlin toolchain for every Capacitor plugin subproject. Plugins such as
// @capacitor/geolocation read rootProject.ext.kotlin_version and otherwise fall back to
// Kotlin 2.2.20. Keeping the app and plugin compiler on the same toolchain prevents
// metadata incompatibilities during the Android release build.
patch(join(android, "variables.gradle"), (text) => {
  if (/^\s*kotlin_version\s*=/m.test(text)) {
    return text.replace(/^\s*kotlin_version\s*=.*$/m, "    kotlin_version = '2.2.20'");
  }
  return insertAfter(
    text,
    "ext {",
    "    kotlin_version = '2.2.20'"
  );
});

patch(join(app, "build.gradle"), (text) => {
  let out = text;
  out = insertAfter(out, "apply plugin: 'com.android.application'", "apply plugin: 'org.jetbrains.kotlin.android'");
  out = removeLineContaining(out, "JARVIS_PICOVOICE_ACCESS_KEY");
  out = removeLineContaining(out, "picovoiceAccessKey");
  out = removeLineContaining(out, "ai.picovoice:porcupine-android");
  out = removeLineContaining(out, "xyz.rementia:openwakeword");
  out = removeLineContaining(out, "kotlinx-coroutines-android");
  if (!out.includes('androidx.webkit:webkit')) {
    out = insertAfter(
      out,
      'implementation "androidx.core:core-splashscreen:$coreSplashScreenVersion"',
      '    implementation "androidx.webkit:webkit:$androidxWebkitVersion"'
    );
  }
  if (!out.includes("kotlinOptions")) {
    out = out.replace(
      /(\n\s*buildFeatures\s*\{[\s\S]*?\n\s*\}\n)(\s*\}\n)/,
      `$1    kotlinOptions {\n        jvmTarget = "21"\n    }\n$2`
    );
  } else {
    out = out.replace(/jvmTarget\s*=\s*["'][^"']+["']/, 'jvmTarget = "21"');
  }
  const signingPreamble = `def jarvisKeystorePath = System.getenv("JARVIS_ANDROID_KEYSTORE_PATH") ?: ""
def jarvisKeystorePassword = System.getenv("JARVIS_ANDROID_KEYSTORE_PASSWORD") ?: ""
def jarvisKeyAlias = System.getenv("JARVIS_ANDROID_KEY_ALIAS") ?: ""
def jarvisKeyPassword = System.getenv("JARVIS_ANDROID_KEY_PASSWORD") ?: ""
def jarvisSigningEnabled = jarvisKeystorePath && jarvisKeystorePassword && jarvisKeyAlias && jarvisKeyPassword
`;
  out = insertBefore(out, "android {", signingPreamble);
  out = insertBefore(
    out,
    "    buildTypes {",
    `    signingConfigs {
        if (jarvisSigningEnabled) {
            jarvisRelease {
                storeFile file(jarvisKeystorePath)
                storePassword jarvisKeystorePassword
                keyAlias jarvisKeyAlias
                keyPassword jarvisKeyPassword
            }
        }
    }
`
  );
  out = insertAfter(
    out,
    "            minifyEnabled false",
    "            if (jarvisSigningEnabled) signingConfig signingConfigs.jarvisRelease"
  );
  if (androidVersionCode) {
    const replaced = out.replace(/versionCode\s+\d+/, `versionCode ${androidVersionCode}`);
    if (replaced === out) throw new Error("Could not locate Android versionCode in generated build.gradle");
    out = replaced;
  }
  if (androidVersionName) {
    const replaced = out.replace(/versionName\s+["'][^"']*["']/, `versionName "${androidVersionName}"`);
    if (replaced === out) throw new Error("Could not locate Android versionName in generated build.gradle");
    out = replaced;
  }
  return out;
});

console.log(
  `[android-native] applied JarvisWake Android native plugin with Portuguese Jarvis trigger` +
    (androidSigningEnv.path ? " and stable release signing" : "") +
    (androidVersionName ? ` (${androidVersionName}, code ${androidVersionCode})` : "")
);
