package chat.jarvis.live

import android.Manifest
import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

@CapacitorPlugin(
    name = "JarvisLive",
    permissions = [
        Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone"),
    ],
)
class JarvisLivePlugin : Plugin() {
    private var receiver: BroadcastReceiver? = null
    private var status = LiveStatus(state = "stopped")
    private var pendingStart: PluginCall? = null

    override fun load() {
        receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action != JarvisLiveEvents.ACTION_STATE) return
                status = statusFromIntent(intent)
                notifyListeners("state", status.toJs(), true)
            }
        }
        ContextCompat.registerReceiver(
            context,
            receiver!!,
            IntentFilter(JarvisLiveEvents.ACTION_STATE),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        notifyListeners("state", status.toJs(), true)
    }

    override fun handleOnDestroy() {
        receiver?.let { runCatching { context.unregisterReceiver(it) } }
        receiver = null
        pendingStart = null
    }

    @PluginMethod
    fun isSupported(call: PluginCall) {
        call.resolve(JSObject().put("supported", true))
    }

    @PluginMethod
    fun status(call: PluginCall) {
        call.resolve(status.toJs())
    }

    @PluginMethod
    fun start(call: PluginCall) {
        val options = runCatching { parseOptions(call) }.getOrElse {
            call.reject(it.message ?: "Opções de Live inválidas", "live_invalid_command")
            return
        }
        if (!appIsForeground()) {
            call.reject("O Live só pode ser iniciado com o aplicativo visível", "live_native_unavailable")
            return
        }
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            pendingStart = call
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback")
            return
        }
        startService(options, call)
    }

    @PermissionCallback
    private fun microphonePermissionCallback(call: PluginCall) {
        val pending = pendingStart
        pendingStart = null
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Permissão de microfone negada. Autorize o microfone para usar o Live.", "live_permission_required")
            return
        }
        val options = runCatching { parseOptions(call) }.getOrElse {
            pending?.reject(it.message ?: "Opções de Live inválidas", "live_invalid_command")
            return
        }
        startService(options, pending ?: call)
    }

    @PluginMethod
    fun pause(call: PluginCall) {
        sendAction(JarvisLiveService.ACTION_PAUSE)
        call.resolve(status.toJs())
    }

    @PluginMethod
    fun resume(call: PluginCall) {
        sendAction(JarvisLiveService.ACTION_RESUME)
        call.resolve(status.toJs())
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        sendAction(JarvisLiveService.ACTION_STOP)
        status = status.copy(state = "stopping")
        call.resolve(status.toJs())
    }

    private fun startService(options: LiveOptions, call: PluginCall) {
        val intent = Intent(context, JarvisLiveService::class.java)
            .setAction(JarvisLiveService.ACTION_START)
            .putExtra(JarvisLiveService.EXTRA_HUB_URL, options.hubUrl)
            .putExtra(JarvisLiveService.EXTRA_LIVE_SESSION_ID, options.liveSessionId)
            .putExtra(JarvisLiveService.EXTRA_TICKET, options.ticket)
            .putExtra(JarvisLiveService.EXTRA_RESUME_TOKEN, options.resumeToken)
            .putExtra(JarvisLiveService.EXTRA_SESSION_ID, options.sessionId)
            .putExtra(JarvisLiveService.EXTRA_RUNNER_ID, options.runnerId)
        try {
            ContextCompat.startForegroundService(context, intent)
            status = LiveStatus(
                state = "starting",
                liveSessionId = options.liveSessionId,
                sessionId = options.sessionId,
                runnerId = options.runnerId,
            )
            call.resolve(status.toJs())
        } catch (error: Exception) {
            call.reject(error.message ?: "Não consegui iniciar o host nativo do Live", "live_native_unavailable", error)
        }
    }

    private fun sendAction(action: String) {
        runCatching { context.startService(Intent(context, JarvisLiveService::class.java).setAction(action)) }
    }

    private fun parseOptions(call: PluginCall): LiveOptions {
        val hubUrl = normalizeHubUrl(call.getString("hubUrl", ""))
        val liveSessionId = required(call.getString("liveSessionId"), "liveSessionId")
        val ticket = required(call.getString("ticket"), "ticket")
        val resumeToken = required(call.getString("resumeToken"), "resumeToken")
        val sessionId = required(call.getString("sessionId"), "sessionId")
        val runnerId = required(call.getString("runnerId"), "runnerId")
        require(ticket.length in 16..512) { "ticket inválido" }
        require(resumeToken.length in 16..512) { "resumeToken inválido" }
        return LiveOptions(hubUrl, liveSessionId, ticket, resumeToken, sessionId, runnerId)
    }

    private fun normalizeHubUrl(raw: String?): String {
        val uri = Uri.parse(raw?.trim().orEmpty())
        val scheme = uri.scheme?.lowercase() ?: ""
        require(scheme == "http" || scheme == "https") { "hubUrl deve usar http ou https" }
        require(!uri.host.isNullOrBlank()) { "hubUrl precisa ter um host" }
        require(uri.path.isNullOrEmpty() || uri.path == "/") { "hubUrl deve ser uma origem" }
        require(uri.query == null && uri.fragment == null) { "hubUrl não pode conter query ou fragmento" }
        val authority = if (uri.port >= 0) "${uri.host}:${uri.port}" else uri.host!!
        return "$scheme://$authority"
    }

    private fun required(value: String?, name: String): String =
        value?.trim()?.takeIf { it.isNotEmpty() } ?: throw IllegalArgumentException("$name é obrigatório")

    private fun appIsForeground(): Boolean {
        val process = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(process)
        return process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND ||
            process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
    }

    private fun statusFromIntent(intent: Intent): LiveStatus = LiveStatus(
        state = intent.getStringExtra(JarvisLiveEvents.EXTRA_STATE) ?: "stopped",
        liveSessionId = intent.getStringExtra(JarvisLiveEvents.EXTRA_LIVE_SESSION_ID),
        sessionId = intent.getStringExtra(JarvisLiveEvents.EXTRA_SESSION_ID),
        runnerId = intent.getStringExtra(JarvisLiveEvents.EXTRA_RUNNER_ID),
        errorCode = intent.getStringExtra(JarvisLiveEvents.EXTRA_ERROR_CODE),
        reason = intent.getStringExtra(JarvisLiveEvents.EXTRA_REASON),
    )

    private data class LiveOptions(
        val hubUrl: String,
        val liveSessionId: String,
        val ticket: String,
        val resumeToken: String,
        val sessionId: String,
        val runnerId: String,
    )

    private data class LiveStatus(
        val state: String,
        val liveSessionId: String? = null,
        val sessionId: String? = null,
        val runnerId: String? = null,
        val errorCode: String? = null,
        val reason: String? = null,
    ) {
        fun toJs(): JSObject {
            val result = JSObject()
                .put("supported", true)
                .put("state", state)
                .put("platform", "android")
            liveSessionId?.let { result.put("liveSessionId", it) }
            sessionId?.let { result.put("sessionId", it) }
            runnerId?.let { result.put("runnerId", it) }
            errorCode?.let { result.put("errorCode", it) }
            reason?.let { result.put("reason", it) }
            return result
        }
    }
}
