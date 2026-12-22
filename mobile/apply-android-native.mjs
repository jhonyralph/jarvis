import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const android = join(here, "android");
const app = join(android, "app");
const main = join(app, "src", "main");
const assetsDir = join(main, "assets");
const wakeModelSource = join(here, "wake-models", "jarvis.onnx");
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

// Keep wake detection local and continuous. The Android library owns AudioRecord and runs the
// reviewed Jarvis model without sending pre-trigger audio to the network. The model is a tracked
// build input, not a runtime download or a renamed model for another phrase.
const JARVIS_MODEL_SHA256 = "80ca570825dff517b7c7784522beae0cb17fa9262191f4f0d356a80d89cf023d";
const wakeAssets = [
  {
    name: "melspectrogram.onnx",
    url: "https://huggingface.co/Soulcreek2/speechkit-wakeword-models/resolve/main/melspectrogram.onnx",
  },
  {
    name: "embedding_model.onnx",
    url: "https://huggingface.co/Soulcreek2/speechkit-wakeword-models/resolve/main/embedding_model.onnx",
  },
  {
    name: "jarvis.onnx",
    source: wakeModelSource,
    sha256: JARVIS_MODEL_SHA256,
  },
];

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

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
  // Never leave the retired model in the generated APK tree: its presence could hide a
  // stale build and make a future regression look like a working Jarvis detector.
  remove(join(assetsDir, "hey_jarvis.onnx"));
  for (const asset of wakeAssets) {
    const target = join(assetsDir, asset.name);
    let buffer;
    if (asset.source) {
      if (!existsSync(asset.source)) {
        throw new Error(`Missing reviewed wake model: ${asset.source}`);
      }
      buffer = readFileSync(asset.source);
      const actual = sha256(buffer);
      if (asset.sha256 && actual !== asset.sha256) {
        throw new Error(`Wake model hash mismatch for ${asset.name}: expected ${asset.sha256}, got ${actual}`);
      }
      console.log(`[android-native] copying ${asset.name} (${actual})`);
    } else {
      if (existsSync(target)) continue;
      console.log(`[android-native] downloading ${asset.name}`);
      const response = await fetch(asset.url, {
        headers: { "User-Agent": "jarvis-android-build" },
      });
      if (!response.ok) {
        throw new Error(`Failed to download ${asset.name}: HTTP ${response.status}`);
      }
      buffer = Buffer.from(await response.arrayBuffer());
    }
    if (buffer.length < 1024) {
      throw new Error(`Downloaded ${asset.name} is unexpectedly small (${buffer.length} bytes)`);
    }
    if (!existsSync(target) || sha256(readFileSync(target)) !== (asset.sha256 || sha256(buffer))) {
      writeFileSync(target, buffer);
    }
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
    // Idioma escolhido na UI web (pt/en/es). Fica no mesmo arquivo de prefs para que o serviço,
    // iniciado depois ou após reboot, já nasça no idioma certo sem depender do WebView.
    static final String PREF_LANG = "lang";
    static final String EXTRA_AT = "at";
    static final String EXTRA_HEARD = "heard";
    static final String EXTRA_COMMAND = "command";
    static final String EXTRA_RUNNING = "running";
    static final String EXTRA_ERROR = "error";
    static final String EXTRA_ERROR_CODE = "errorCode";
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
        report.append("app_version=").append(appVersion(context)).append(System.lineSeparator());
        report.append("android_sdk=").append(Build.VERSION.SDK_INT).append(System.lineSeparator());
        report.append("device=").append(clean(Build.MANUFACTURER + " " + Build.MODEL, 100)).append(System.lineSeparator());
        report.append("events (epoch_ms|component|event|detail)").append(System.lineSeparator());
        String events = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(PREF_DIAGNOSTICS, "");
        report.append(events.isEmpty() ? "(no events)" : events);
        report.append(System.lineSeparator());
        return report.toString();
    }

    private static String appVersion(Context context) {
        try {
            android.content.pm.PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            String name = info.versionName == null || info.versionName.trim().isEmpty() ? "unknown" : info.versionName.trim();
            long code = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
            return name + " (" + code + ")";
        } catch (Exception ignored) {
            return "unknown";
        }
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

// Textos nativos visíveis (notificação, toasts, erros devolvidos à UI) seguem o idioma escolhido na
// UI web, não o do aparelho. A tabela fica no código porque o projeto Android é gerado por este
// script: pastas values-xx também teriam de ser geradas e o Android as escolheria pelo aparelho.
write(join(javaDir, "JarvisI18n.java"), `package chat.jarvis.app;

import android.content.Context;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

final class JarvisI18n {
    private static final String[] LANGS = { "pt", "en", "es" };
    private static final Map<String, String[]> TABLE = new HashMap<>();

    static {
        // Ordem fixa: pt, en, es. Frases faladas pela voz do Jarvis NÃO entram aqui.
        put("wake_notification_listening", "Escutando %s", "Listening for %s", "Escuchando %s");
        put("wake_action_stop", "Parar", "Stop", "Detener");
        put("wake_channel_name", "Palavra de ativação do Jarvis", "Jarvis wake word", "Palabra de activación de Jarvis");
        put("wake_channel_description", "Mantém o microfone escutando Jarvis.", "Keeps the microphone listening for Jarvis.", "Mantiene el micrófono escuchando a Jarvis.");
        put("wake_only_jarvis", "O único gatilho do APK é Jarvis.", "Jarvis is the only wake word in this app.", "Jarvis es la única palabra de activación de esta app.");
        put("wake_foreground_only", "O listener do Android só funciona com o app aberto.", "The Android listener only works while the app is open.", "El listener de Android solo funciona con la app abierta.");
        put("wake_model_load_failed", "não foi possível carregar o modelo Jarvis", "could not load the Jarvis model", "no se pudo cargar el modelo Jarvis");
        put("wake_model_missing", "modelo Jarvis não está instalado ou é inválido", "the Jarvis model is not installed or is invalid", "el modelo Jarvis no está instalado o no es válido");
        put("wake_invalid_hub", "Endereço do Hub inválido.", "Invalid Hub address.", "Dirección del Hub no válida.");
        put("wake_mic_denied", "Permissão de microfone negada.", "Microphone permission denied.", "Permiso de micrófono denegado.");
        put("wake_mic_denied_detail", "Permissão de microfone negada. Abra as configurações do Android para permitir o microfone.", "Microphone permission denied. Open Android settings to allow the microphone.", "Permiso de micrófono denegado. Abre la configuración de Android para permitir el micrófono.");
        put("wake_start_failed", "Não consegui iniciar o serviço de escuta: %s", "Couldn't start the listening service: %s", "No pude iniciar el servicio de escucha: %s");
        put("lang_unsupported", "Idioma não suportado: %s. Use pt, en ou es.", "Unsupported language: %s. Use pt, en or es.", "Idioma no compatible: %s. Usa pt, en o es.");
        put("activity_no_browser", "Nenhum navegador disponível para baixar o arquivo", "No browser available to download the file", "No hay ningún navegador disponible para descargar el archivo");
        put("activity_copy_link", "Copiar link", "Copy link", "Copiar enlace");
        put("activity_open_link", "Abrir link", "Open link", "Abrir enlace");
        put("activity_link_copied", "Link copiado", "Link copied", "Enlace copiado");
        put("activity_link_open_failed", "Não foi possível abrir o link", "Couldn't open the link", "No se pudo abrir el enlace");
    }

    private JarvisI18n() {}

    private static void put(String key, String pt, String en, String es) {
        TABLE.put(key, new String[] { pt, en, es });
    }

    /** Aceita pt/en/es (e variantes regionais como pt-BR); qualquer outro valor vira null. */
    static String normalize(String raw) {
        if (raw == null) return null;
        String value = raw.trim().toLowerCase(Locale.ROOT).replace('_', '-');
        int dash = value.indexOf('-');
        if (dash > 0) value = value.substring(0, dash);
        for (String lang : LANGS) {
            if (lang.equals(value)) return lang;
        }
        return null;
    }

    /** Ordem: idioma salvo pela UI -> idioma do aparelho (es/en) -> pt. */
    static String lang(Context context) {
        if (context != null) {
            try {
                String stored = normalize(context.getSharedPreferences(JarvisWakeEvents.PREFS, Context.MODE_PRIVATE)
                    .getString(JarvisWakeEvents.PREF_LANG, null));
                if (stored != null) return stored;
            } catch (Exception ignored) {
                // Sem prefs legíveis, cai no idioma do aparelho em vez de quebrar a notificação.
            }
        }
        String device = Locale.getDefault().getLanguage();
        if ("es".equals(device) || "en".equals(device)) return device;
        return "pt";
    }

    static void setLang(Context context, String lang) {
        context.getSharedPreferences(JarvisWakeEvents.PREFS, Context.MODE_PRIVATE)
            .edit().putString(JarvisWakeEvents.PREF_LANG, lang).apply();
    }

    static String tr(Context context, String key, Object... args) {
        String[] row = TABLE.get(key);
        if (row == null) return key;
        String lang = lang(context);
        String text = row["en".equals(lang) ? 1 : "es".equals(lang) ? 2 : 0];
        return args == null || args.length == 0 ? text : String.format(Locale.ROOT, text, args);
    }
}
`);

remove(join(javaDir, "JarvisWakeService.java"));
write(join(javaDir, "JarvisWakeService.kt"), `
package chat.jarvis.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.rementia.openwakeword.lib.WakeWordEngine
import com.rementia.openwakeword.lib.model.DetectionMode
import com.rementia.openwakeword.lib.model.WakeWordModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.util.concurrent.CancellationException
import java.util.Locale

class JarvisWakeService : Service() {
    companion object {
        const val ACTION_START = "chat.jarvis.app.JARVIS_WAKE_START"
        const val EXTRA_KEYWORD = "keyword"
        const val EXTRA_MODE = "mode"

        private const val NOTIFICATION_ID = 4217
        private const val CHANNEL_ID = "jarvis_wake_silent_v3"
        private const val DEFAULT_MODEL = "jarvis.onnx"
        private const val DEFAULT_KEYWORD = "Jarvis"
        private const val DEFAULT_MODE = "foreground"
        private const val DEFAULT_THRESHOLD = 0.30f
        private const val DETECTION_COOLDOWN_MS = 2_000L

        // O Android guarda o nome do canal na primeira criação; recriar com o mesmo id é a forma
        // permitida de renomeá-lo quando o idioma muda (importância e som existentes não mudam).
        @JvmStatic
        fun refreshChannel(context: Context, createIfMissing: Boolean) {
            if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O) {
                return
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (!createIfMissing && manager.getNotificationChannel(CHANNEL_ID) == null) {
                return
            }
            val channel = NotificationChannel(
                CHANNEL_ID,
                JarvisI18n.tr(context, "wake_channel_name"),
                NotificationManager.IMPORTANCE_LOW
            )
            channel.description = JarvisI18n.tr(context, "wake_channel_description")
            channel.setSound(null, null)
            channel.enableVibration(false)
            channel.setShowBadge(false)
            manager.createNotificationChannel(channel)
        }
    }

    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, error ->
            if (error !is CancellationException) {
                handleEngineFailure(error)
            }
        }
    )
    private var wakeWordEngine: WakeWordEngine? = null
    private var detectionJob: Job? = null
    private var mode = DEFAULT_MODE
    private var lastError = ""
    private var lastErrorCode: String? = null

    private fun diag(event: String, detail: String = "") {
        JarvisWakeEvents.record(this, "service", event, detail)
    }

    private fun handleEngineFailure(error: Throwable) {
        val detail = error.message?.trim()?.take(180).orEmpty().ifEmpty { error.javaClass.simpleName }
        lastError = detail
        diag("engine_failed", "type=" + error.javaClass.simpleName + ";message=" + detail)
        stopWake(lastError)
        stopSelf()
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
            startForeground(NOTIFICATION_ID, notification(JarvisI18n.tr(this, "wake_notification_listening", DEFAULT_KEYWORD) + " · " + mode))
            startWake(intent)
            START_NOT_STICKY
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
        scope.cancel()
        super.onDestroy()
    }

    private fun startWake(intent: Intent?) {
        if (wakeWordEngine != null) {
            diag("start_ignored", "engine=already_created")
            broadcastStatus(true, "")
            return
        }

        val requestedKeyword = intent?.getStringExtra(EXTRA_KEYWORD)?.trim().orEmpty()
        if (requestedKeyword.isNotEmpty()
            && !requestedKeyword.equals("jarvis", ignoreCase = true)
        ) {
            throw IllegalArgumentException(JarvisI18n.tr(this, "wake_only_jarvis"))
        }

        verifyModelAsset()
        val model = WakeWordModel(DEFAULT_KEYWORD, DEFAULT_MODEL, DEFAULT_THRESHOLD)
        val engine = try {
            WakeWordEngine(
                context = applicationContext,
                models = listOf(model),
                detectionMode = DetectionMode.SINGLE_BEST,
                detectionCooldownMs = DETECTION_COOLDOWN_MS,
                scope = scope
            )
        } catch (error: Exception) {
            lastErrorCode = "MODEL_INVALID"
            diag("model_error", "code=MODEL_INVALID;model=" + DEFAULT_MODEL)
            throw IllegalStateException("MODEL_INVALID: " + JarvisI18n.tr(this, "wake_model_load_failed"), error)
        }

        detectionJob = scope.launch {
            engine.detections.collect {
                onWakeDetected()
            }
        }
        wakeWordEngine = engine
        lastError = ""
        lastErrorCode = null
        diag("listener_armed", "mode=" + mode + ";engine=openwakeword;model=" + DEFAULT_MODEL + ";keyword=" + DEFAULT_KEYWORD)
        engine.start()
        broadcastStatus(true, "")
    }

    private fun verifyModelAsset() {
        diag("model_load_started", "model=" + DEFAULT_MODEL)
        try {
            applicationContext.assets.open(DEFAULT_MODEL).use { input ->
                if (input.available() <= 0) throw IllegalStateException("empty asset")
            }
        } catch (error: Exception) {
            lastErrorCode = if (error is java.io.FileNotFoundException) "MODEL_MISSING" else "MODEL_INVALID"
            diag("model_error", "code=" + lastErrorCode + ";model=" + DEFAULT_MODEL)
            throw IllegalStateException(lastErrorCode + ": " + JarvisI18n.tr(this, "wake_model_missing"), error)
        }
    }

    private fun onWakeDetected() {
        val at = System.currentTimeMillis()
        diag("wake_detected", "phrase=" + DEFAULT_KEYWORD)
        val prefs = getSharedPreferences(JarvisWakeEvents.PREFS, MODE_PRIVATE)
        prefs.edit()
            .putLong(JarvisWakeEvents.PREF_LAST_WAKE_AT, at)
            .putString(JarvisWakeEvents.PREF_LAST_HEARD, DEFAULT_KEYWORD)
            .putString(JarvisWakeEvents.PREF_LAST_COMMAND, "")
            .apply()

        val wake = Intent(JarvisWakeEvents.ACTION_WAKE).setPackage(packageName)
        wake.putExtra(JarvisWakeEvents.EXTRA_AT, at)
        wake.putExtra(JarvisWakeEvents.EXTRA_HEARD, DEFAULT_KEYWORD)
        sendBroadcast(wake)

        val open = Intent(this, MainActivity::class.java)
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
        open.putExtra(JarvisWakeEvents.EXTRA_AT, at)
        open.putExtra(JarvisWakeEvents.EXTRA_HEARD, DEFAULT_KEYWORD)
        startActivity(open)

        // Release AudioRecord immediately so the WebView can request the native GPT Live ticket.
        stopWake("")
        stopSelf()
    }

    private fun stopWake(error: String) {
        val wasActive = wakeWordEngine != null || detectionJob != null
        if (wasActive) diag("stop_wake", "error=" + error.isNotBlank())
        detectionJob?.cancel()
        detectionJob = null
        wakeWordEngine?.release()
        wakeWordEngine = null
        if (wasActive) broadcastStatus(false, error)
    }

    private fun broadcastStatus(running: Boolean, error: String?) {
        diag("status_broadcast", "running=" + running + ";error=" + (!error.isNullOrBlank()) + ";mode=" + mode)
        val status = Intent(JarvisWakeEvents.ACTION_STATUS).setPackage(packageName)
        status.putExtra(JarvisWakeEvents.EXTRA_RUNNING, running)
        status.putExtra(JarvisWakeEvents.EXTRA_ERROR, error ?: "")
        status.putExtra(JarvisWakeEvents.EXTRA_ERROR_CODE, lastErrorCode ?: "")
        status.putExtra(JarvisWakeEvents.EXTRA_MODE, mode)
        sendBroadcast(status)
    }

    private fun normalizeMode(value: String?): String {
        return when (value?.lowercase(Locale.ROOT)) {
            "disabled" -> "disabled"
            "foreground", null, "" -> DEFAULT_MODE
            else -> throw IllegalArgumentException(JarvisI18n.tr(this, "wake_foreground_only"))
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
            .addAction(0, JarvisI18n.tr(this, "wake_action_stop"), stopIntent)
            .build()
    }

    private fun ensureChannel() {
        // Recria sempre: além de criar na primeira vez, renomeia o canal se o idioma mudou.
        refreshChannel(this, true)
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
    private String lastErrorCode = "";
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
                    lastErrorCode = intent.getStringExtra(JarvisWakeEvents.EXTRA_ERROR_CODE);
                    if (lastErrorCode == null) {
                        lastErrorCode = "";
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
            call.reject(JarvisI18n.tr(getContext(), "wake_invalid_hub"));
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

    // A UI web chama isto ao abrir e a cada troca de idioma. Persistir nas prefs (e não só em
    // memória) garante que o serviço iniciado depois, ou após um reboot, já use o idioma escolhido.
    @PluginMethod
    public void setLanguage(PluginCall call) {
        String raw = call.getString("lang", "");
        String lang = JarvisI18n.normalize(raw);
        if (lang == null) {
            call.reject(JarvisI18n.tr(getContext(), "lang_unsupported", raw == null ? "" : raw));
            return;
        }
        JarvisI18n.setLang(getContext(), lang);
        try {
            JarvisWakeService.refreshChannel(getContext(), false);
        } catch (Exception ignored) {
            // Renomear o canal é cosmético; o idioma já ficou salvo para a próxima notificação.
        }
        call.resolve();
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
            lastError = JarvisI18n.tr(getContext(), "wake_mic_denied_detail");
            notifyWakeStatus();
            call.reject(JarvisI18n.tr(getContext(), "wake_mic_denied"));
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
        lastErrorCode = "";
        call.resolve(baseStatus());
        notifyWakeStatus();
    }

    private void startService(PluginCall call) {
        String keyword = call.getString("keyword", "jarvis");
        JarvisWakeEvents.record(getContext(), "plugin", "start_service", "mode=" + call.getString("mode", "foreground"));
        if (keyword != null && !keyword.trim().isEmpty()
                && !"jarvis".equalsIgnoreCase(keyword.trim())) {
            call.reject(JarvisI18n.tr(getContext(), "wake_only_jarvis"));
            return;
        }
        String requestedMode = call.getString("mode", "foreground");
        if (!"foreground".equals(requestedMode)) {
            call.reject(JarvisI18n.tr(getContext(), "wake_foreground_only"));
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
            lastErrorCode = "";
            call.resolve(baseStatus());
            notifyWakeStatus();
        } catch (Exception error) {
            running = false;
            lastError = error.getMessage() == null ? error.toString() : error.getMessage();
            JarvisWakeEvents.record(getContext(), "plugin", "start_failed", "type=" + error.getClass().getSimpleName());
            notifyWakeStatus();
            call.reject(JarvisI18n.tr(getContext(), "wake_start_failed", lastError));
        }
    }

    private JSObject baseStatus() {
        JSObject result = new JSObject();
        result.put("supported", true);
        result.put("running", running);
        PermissionState permission = getPermissionState("microphone");
        result.put("permission", permission == PermissionState.GRANTED ? "granted" : "not_granted");
        result.put("permissionGranted", permission == PermissionState.GRANTED);
        result.put("keyword", "jarvis");
        result.put("phrase", "Jarvis");
        result.put("model", "jarvis.onnx");
        result.put("mode", mode);
        result.put("engine", "openwakeword");
        if (lastError != null && !lastError.isEmpty()) {
            result.put("error", lastError);
        }
        if (lastErrorCode != null && !lastErrorCode.isEmpty()) {
            result.put("errorCode", lastErrorCode);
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
import android.os.Handler;
import android.os.Looper;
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
    private final Handler lifecycleHandler = new Handler(Looper.getMainLooper());
    private final Runnable stopWakeWhenHidden = () ->
            stopService(new Intent(MainActivity.this, JarvisWakeService.class));

    @Override
    public void onStart() {
        super.onStart();
        lifecycleHandler.removeCallbacks(stopWakeWhenHidden);
    }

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
        // WebView does not save attachment responses by itself. Hand HTTP downloads to the
        // system browser, which owns storage/progress and leaves the Jarvis activity intact.
        webView.setDownloadListener((url, userAgent, disposition, mime, length) -> {
            Uri target = Uri.parse(url);
            if (!"https".equalsIgnoreCase(target.getScheme()) && !"http".equalsIgnoreCase(target.getScheme())) return;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, target).addCategory(Intent.CATEGORY_BROWSABLE));
            } catch (android.content.ActivityNotFoundException error) {
                android.widget.Toast.makeText(MainActivity.this, JarvisI18n.tr(MainActivity.this, "activity_no_browser"), android.widget.Toast.LENGTH_LONG).show();
            }
        });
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
                    .setItems(new String[] {
                            JarvisI18n.tr(MainActivity.this, "activity_copy_link"),
                            JarvisI18n.tr(MainActivity.this, "activity_open_link")
                    }, (dialog, which) -> {
                        if (which == 0) {
                            ClipboardManager clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                            if (clipboard != null) {
                                clipboard.setPrimaryClip(ClipData.newPlainText("link", target));
                                android.widget.Toast.makeText(MainActivity.this, JarvisI18n.tr(MainActivity.this, "activity_link_copied"), android.widget.Toast.LENGTH_SHORT).show();
                            }
                        } else if (which == 1) {
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(target)));
                            } catch (Exception ignored) {
                                android.widget.Toast.makeText(MainActivity.this, JarvisI18n.tr(MainActivity.this, "activity_link_open_failed"), android.widget.Toast.LENGTH_SHORT).show();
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

    @Override
    public void onStop() {
        super.onStop();
        if (!isChangingConfigurations()) {
            // Permission sheets and short WebView transitions can produce a transient stop.
            // Give onStart a chance to cancel before treating the app as really hidden.
            lifecycleHandler.postDelayed(stopWakeWhenHidden, 750L);
        }
    }

    @Override
    public void onDestroy() {
        lifecycleHandler.removeCallbacks(stopWakeWhenHidden);
        super.onDestroy();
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
                    "PushNotifications", "Share", "NativeBiometric", "SendIntent", "JarvisContext", "JarvisWake", "JarvisLive"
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
  // Foto pelo app de câmera do aparelho (botão 📷). Sem declarar a consulta, o Android 11+ esconde o app
  // de câmera e o WebView cai no seletor de arquivos. A permissão CAMERA fica de fora de propósito:
  // declarada e não concedida, ela passaria a BLOQUEAR essa mesma chamada.
  if (!out.includes("android.media.action.IMAGE_CAPTURE")) {
    out = out.replace("</manifest>", `    <queries>\n        <intent>\n            <action android:name="android.media.action.IMAGE_CAPTURE" />\n        </intent>\n    </queries>\n</manifest>`);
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
  if (!out.includes("xyz.rementia:openwakeword")) {
    out = out.replace(
      /implementation\s+"androidx\.core:core-splashscreen:\$coreSplashScreenVersion"/,
      `$&\n    implementation "xyz.rementia:openwakeword:0.1.5"\n    implementation "org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0"`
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
    const versionCodePattern = /versionCode\s+\d+/;
    if (!versionCodePattern.test(out)) throw new Error("Could not locate Android versionCode in generated build.gradle");
    out = out.replace(versionCodePattern, `versionCode ${androidVersionCode}`);
  }
  if (androidVersionName) {
    const versionNamePattern = /versionName\s+["'][^"']*["']/;
    if (!versionNamePattern.test(out)) throw new Error("Could not locate Android versionName in generated build.gradle");
    out = out.replace(versionNamePattern, `versionName "${androidVersionName}"`);
  }
  return out;
});

console.log(
  `[android-native] applied JarvisWake Android native plugin with local openWakeWord Jarvis trigger` +
    (androidSigningEnv.path ? " and stable release signing" : "") +
    (androidVersionName ? ` (${androidVersionName}, code ${androidVersionCode})` : "")
);
