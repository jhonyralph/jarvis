package chat.jarvis.live

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.DataChannel
import org.webrtc.audio.JavaAudioDeviceModule
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.TimeUnit

class JarvisLiveService : Service() {
    companion object {
        const val ACTION_START = "chat.jarvis.app.JARVIS_LIVE_START"
        const val ACTION_PAUSE = "chat.jarvis.app.JARVIS_LIVE_PAUSE"
        const val ACTION_RESUME = "chat.jarvis.app.JARVIS_LIVE_RESUME"
        const val ACTION_STOP = "chat.jarvis.app.JARVIS_LIVE_STOP"
        const val EXTRA_HUB_URL = "hubUrl"
        const val EXTRA_LIVE_SESSION_ID = "liveSessionId"
        const val EXTRA_TICKET = "ticket"
        const val EXTRA_RESUME_TOKEN = "resumeToken"
        const val EXTRA_SESSION_ID = "sessionId"
        const val EXTRA_RUNNER_ID = "runnerId"

        private const val NOTIFICATION_ID = 4221
        private const val CHANNEL_ID = "jarvis_live_v1"

        // O Android guarda o nome do canal na primeira criação; recriar com o mesmo id é a forma
        // permitida de renomeá-lo quando o idioma muda (importância e som existentes não mudam).
        internal fun refreshChannel(context: Context, createIfMissing: Boolean) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (!createIfMissing && manager.getNotificationChannel(CHANNEL_ID) == null) return
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_ID, JarvisLiveI18n.tr(context, "channel_name"), NotificationManager.IMPORTANCE_LOW).apply {
                    description = JarvisLiveI18n.tr(context, "channel_description")
                    setSound(null, null)
                    enableVibration(false)
                    setShowBadge(false)
                },
            )
        }
    }

    private var runtime: LiveRuntime? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val hubUrl = intent.getStringExtra(EXTRA_HUB_URL)
                val liveSessionId = intent.getStringExtra(EXTRA_LIVE_SESSION_ID)
                val ticket = intent.getStringExtra(EXTRA_TICKET)
                val resumeToken = intent.getStringExtra(EXTRA_RESUME_TOKEN)
                val sessionId = intent.getStringExtra(EXTRA_SESSION_ID)
                val runnerId = intent.getStringExtra(EXTRA_RUNNER_ID)
                if (listOf(hubUrl, liveSessionId, ticket, resumeToken, sessionId, runnerId).any { it.isNullOrBlank() }) {
                    JarvisLiveEvents.broadcast(this, "error", liveSessionId, sessionId, runnerId, "live_invalid_command", JarvisLiveI18n.tr(this, "options_incomplete"))
                    stopSelf()
                    return START_NOT_STICKY
                }
                startForegroundCompat(notification(JarvisLiveI18n.tr(this, "notification_connecting"), "pause"))
                runtime?.close("replaced", notify = false)
                runtime = LiveRuntime(applicationContext) { state, code, reason ->
                    updateNotification(state, reason)
                    JarvisLiveEvents.broadcast(this, state, liveSessionId, sessionId, runnerId, code, reason)
                    if (state == "stopped" || state == "error") {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                }.also {
                    it.start(hubUrl!!, liveSessionId!!, ticket!!, resumeToken!!, sessionId!!, runnerId!!)
                }
            }
            ACTION_PAUSE -> runtime?.pause()
            ACTION_RESUME -> runtime?.resume()
            ACTION_STOP -> {
                runtime?.stop()
                if (runtime == null) {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        runtime?.close("service_destroy")
        runtime = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun updateNotification(state: String, reason: String?) {
        val action = if (state == "paused") "resume" else "pause"
        val text = when (state) {
            "active" -> JarvisLiveI18n.tr(this, "notification_active")
            "paused" -> JarvisLiveI18n.tr(this, "notification_paused")
            "reconnecting", "starting" -> JarvisLiveI18n.tr(this, "notification_reconnecting")
            "stopping" -> "${JarvisLiveI18n.tr(this, "notification_stopping")}${reason?.let { " · $it" } ?: ""}"
            "error" -> "${JarvisLiveI18n.tr(this, "notification_ended")}${reason?.let { " · $it" } ?: ""}"
        else -> JarvisLiveI18n.tr(this, "notification_stopped")
        }
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        manager.notify(NOTIFICATION_ID, notification(text, action))
    }

    private fun notification(text: String, toggle: String): Notification {
        ensureChannel()
        val open = PendingIntent.getActivity(
            this,
            42210,
            Intent(this, Class.forName("chat.jarvis.app.MainActivity")),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val toggleAction = PendingIntent.getService(
            this,
            42211,
            Intent(this, JarvisLiveService::class.java).setAction(
                if (toggle == "resume") ACTION_RESUME else ACTION_PAUSE,
            ),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this,
            42212,
            Intent(this, JarvisLiveService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.mipmap.sym_def_app_icon)
            .setContentTitle("Jarvis")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .addAction(0, JarvisLiveI18n.tr(this, if (toggle == "resume") "action_resume" else "action_pause"), toggleAction)
            .addAction(0, JarvisLiveI18n.tr(this, "action_stop"), stop)
            .build()
    }

    // Recria sempre: além de criar na primeira vez, renomeia o canal se o idioma mudou.
    private fun ensureChannel() = refreshChannel(this, createIfMissing = true)
}

internal class LiveRuntime(
    private val context: Context,
    private val reconnectHandler: Handler = Handler(Looper.getMainLooper()),
    private val onState: (state: String, errorCode: String?, reason: String?) -> Unit,
) {
    private var socket: WebSocket? = null
    private var client: OkHttpClient? = null
    private var factory: PeerConnectionFactory? = null
    private var audioModule: JavaAudioDeviceModule? = null
    private var peer: PeerConnection? = null
    private var dataChannel: DataChannel? = null
    private var microphone: AudioTrack? = null
    private var audioSource: AudioSource? = null
    private var remoteAudio: AudioTrack? = null
    private var peerGeneration = 0L
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var oldAudioMode = AudioManager.MODE_NORMAL
    private var oldSpeakerphone = false
    private var liveSessionId = ""
    private var sessionId = ""
    private var runnerId = ""
    private var hubUrl = ""
    private var resumeToken = ""
    private var reconnectAttempts = 0
    private var reconnectRunnable: Runnable? = null
    private var reconnecting = false
    private var paused = false
    private var closed = false
    private var closing = false
    private var providerClosed = false
    private var closeReason = "user"
    private var closeTimeout: Runnable? = null
    private var lastActivityAt = 0L
    private val pendingCalls = mutableMapOf<String, String>()
    private val pendingDelegations = mutableMapOf<String, String>()
    private val typedConfirmationDelegations = mutableSetOf<String>()
    private val delegationJobs = mutableMapOf<String, Runnable>()
    private var pendingPlanId: String? = null
    private var confirmationRunnable: Runnable? = null
    private val inputTranscript = StringBuilder()
    private var pendingOfferSocket: WebSocket? = null
    private var pendingOfferSdp: String? = null
    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { change ->
        reconnectHandler.post {
            if (closed || closing) return@post
            if (change == AudioManager.AUDIOFOCUS_LOSS ||
                change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT ||
                change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                paused = true
                microphone?.setEnabled(false)
                remoteAudio?.setEnabled(false)
                socket?.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "pause").toString())
                state("paused", reason = "audio_focus_lost")
            }
        }
    }

    fun start(hubUrl: String, liveSessionId: String, ticket: String, resumeToken: String, sessionId: String, runnerId: String) {
        close("restart", notify = false)
        closed = false
        this.hubUrl = hubUrl
        this.liveSessionId = liveSessionId
        this.resumeToken = resumeToken
        this.sessionId = sessionId
        this.runnerId = runnerId
        reconnectAttempts = 0
        reconnecting = false
        paused = false
        closing = false
        providerClosed = false
        closeReason = "user"
        closeTimeout?.let(reconnectHandler::removeCallbacks)
        closeTimeout = null
        lastActivityAt = 0L
        inputTranscript.clear()
        typedConfirmationDelegations.clear()
        pendingPlanId = null
        confirmationRunnable?.let(reconnectHandler::removeCallbacks)
        confirmationRunnable = null
        pendingOfferSocket = null
        pendingOfferSdp = null
        state("starting")
        connect(ticket)
    }

    private fun connect(ticket: String?) {
        if (closed || closing) return
        val request = Request.Builder().url(toWebSocketUrl(hubUrl)).build()
        client = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()
        socket = client!!.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                postSocketEvent(webSocket) {
                    val message = if (ticket != null) {
                        JSONObject().put("t", "live_auth").put("ticket", ticket)
                    } else {
                        JSONObject().put("t", "live_resume").put("liveSessionId", liveSessionId).put("resumeToken", resumeToken)
                    }
                    webSocket.send(message.toString())
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                postSocketEvent(webSocket) { handleHubMessage(webSocket, text) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                postSocketEvent(webSocket) { connectionLost(t.message ?: "socket do Hub falhou") }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                postSocketEvent(webSocket) { connectionLost(reason.ifBlank { "socket do Hub fechado" }) }
            }
        })
    }

    // All runtime state and native resource ownership live on the service's main looper.
    // Always enqueue callbacks: WebRTC teardown must not run on its signaling thread.
    private fun postSocketEvent(webSocket: WebSocket, action: () -> Unit) {
        reconnectHandler.post {
            if (!closed && socket === webSocket) action()
        }
    }

    private fun postPeerEvent(webSocket: WebSocket, generation: Long, action: () -> Unit) {
        postSocketEvent(webSocket) {
            if (peerGeneration == generation) action()
        }
    }

    private fun connectionLost(reason: String) {
        if (closed || reconnecting) return
        if (closing) {
            finishGracefulClose(reason, providerClosed)
            return
        }
        reconnecting = true
        val oldSocket = socket
        socket = null
        runCatching { oldSocket?.close(1001, reason.take(120)) }
        disposePeer()
        pendingOfferSocket = null
        pendingOfferSdp = null
        pendingCalls.clear()
        pendingDelegations.clear()
        typedConfirmationDelegations.clear()
        pendingPlanId = null
        confirmationRunnable?.let(reconnectHandler::removeCallbacks)
        confirmationRunnable = null
        cancelDelegationJobs()
        state("reconnecting", reason = reason)
        if (reconnectAttempts >= 5) {
            fail("live_network", JarvisLiveI18n.tr(context, "reconnect_failed"))
            return
        }
        val delay = when (reconnectAttempts) {
            0 -> 1_000L
            1 -> 2_000L
            2 -> 4_000L
            3 -> 8_000L
            else -> 10_000L
        }
        reconnectAttempts += 1
        reconnectRunnable?.let(reconnectHandler::removeCallbacks)
        reconnectRunnable = Runnable {
            reconnectRunnable = null
            reconnecting = false
            connect(null)
        }.also { reconnectHandler.postDelayed(it, delay) }
    }

    fun pause() {
        if (closed || closing) return
        socket?.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "pause").toString())
        paused = true
        microphone?.setEnabled(false)
        remoteAudio?.setEnabled(false)
        state("paused")
    }

    fun resume() {
        if (closed || closing) return
        socket?.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "resume").toString())
        paused = false
        microphone?.setEnabled(true)
        remoteAudio?.setEnabled(true)
        state("active")
    }

    fun stop() {
        if (closed || closing) return
        socket?.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "stop").toString())
        requestGracefulClose("user")
    }

    private fun requestGracefulClose(reason: String) {
        if (closed || closing) return
        closing = true
        closeReason = reason
        state("stopping", reason = reason)
        sendData(JSONObject().put("type", "session.close").put("event_id", "jarvis_close_${UUID.randomUUID().toString().replace("-", "")}"))
        closeTimeout?.let(reconnectHandler::removeCallbacks)
        closeTimeout = Runnable { finishGracefulClose(closeReason, providerClosed) }.also { reconnectHandler.postDelayed(it, 8_000L) }
    }

    private fun finishGracefulClose(reason: String, providerWasClosed: Boolean) {
        if (closed) return
        providerClosed = providerWasClosed
        close(reason, notify = false, acknowledge = true)
        state("stopped", reason = reason)
    }

    fun close(reason: String, notify: Boolean = true, acknowledge: Boolean = false) {
        if (closed) return
        closed = true
        closeTimeout?.let(reconnectHandler::removeCallbacks)
        closeTimeout = null
        reconnectRunnable?.let(reconnectHandler::removeCallbacks)
        reconnectRunnable = null
        confirmationRunnable?.let(reconnectHandler::removeCallbacks)
        confirmationRunnable = null
        pendingCalls.clear()
        pendingDelegations.clear()
        typedConfirmationDelegations.clear()
        pendingPlanId = null
        cancelDelegationJobs()
        inputTranscript.clear()
        pendingOfferSocket = null
        pendingOfferSdp = null
        disposePeer()
        runCatching { factory?.dispose() }
        runCatching { audioModule?.release() }
        restoreAudio()
        // The Hub/UI may immediately return the microphone to wake after this acknowledgement.
        if (acknowledge && liveSessionId.isNotBlank()) {
            socket?.send(JSONObject().put("t", "live_close_ack").put("liveSessionId", liveSessionId)
                .put("reason", reason).put("providerClosed", providerClosed).toString())
        }
        runCatching { socket?.close(1000, reason.take(120)) }
        runCatching { client?.dispatcher?.executorService?.shutdown() }
        socket = null
        client = null
        audioModule = null
        factory = null
        closing = false
        if (notify && (reason == "user" || reason == "service_destroy" || reason == "replaced")) state("stopped", reason = reason)
    }

    private fun disposePeer() {
        peerGeneration += 1
        val oldChannel = dataChannel
        val oldPeer = peer
        val oldMicrophone = microphone
        val oldSource = audioSource
        dataChannel = null
        peer = null
        microphone = null
        audioSource = null
        // The remote track belongs to WebRTC's receiver/stream, which disposes it with the peer.
        remoteAudio = null
        runCatching { oldChannel?.unregisterObserver() }
        runCatching { oldChannel?.close() }
        runCatching { oldChannel?.dispose() }
        runCatching { oldPeer?.dispose() }
        runCatching { oldMicrophone?.dispose() }
        runCatching { oldSource?.dispose() }
    }

    private fun handleHubMessage(webSocket: WebSocket, text: String) {
        val message = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (message.optString("t")) {
            "live_auth_ok" -> {
                if (closing) return
                reconnectAttempts = 0
                disposePeer()
                reconnecting = false
                createPeer(webSocket)
            }
            "live_answer" -> {
                val sdp = message.optString("sdp")
                if (sdp.isBlank()) fail("live_invalid_offer", JarvisLiveI18n.tr(context, "sdp_answer_empty"))
                else {
                    peer?.setRemoteDescription(NoOpSdpObserver(), SessionDescription(SessionDescription.Type.ANSWER, sdp))
                    if (paused) webSocket.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "pause").toString())
                }
            }
            "live_state" -> {
                val next = message.optString("state", "starting")
                if (closing && next != "stopped" && next != "error" && next != "stopping") return
                when (next) {
                    "paused" -> { paused = true; microphone?.setEnabled(false); remoteAudio?.setEnabled(false) }
                    "active" -> {
                        microphone?.setEnabled(!paused)
                        remoteAudio?.setEnabled(!paused)
                    }
                    "stopping" -> requestGracefulClose(message.optString("reason", "hub_request"))
                    "stopped", "error" -> {
                        val reason = message.optString("reason", next)
                        close(reason, notify = false)
                        state(next, reason = reason)
                    }
                }
                if (!closed) state(next, reason = message.optString("reason").takeIf { it.isNotBlank() })
            }
            "live_reply" -> {
                val delegationId = message.optString("delegationId")
                if (delegationId.isNotBlank()) {
                    val typedConfirmation = typedConfirmationDelegations.remove(delegationId)
                    pendingDelegations.entries.removeIf { it.value == delegationId }
                    if (typedConfirmation) {
                        pendingPlanId = null
                        sendData(JSONObject()
                            .put("type", "session.thinking.append")
                            .put("event_id", "jarvis_confirm_result_${UUID.randomUUID().toString().replace("-", "")}")
                            .put("delegation_id", JSONObject.NULL)
                            .put("content", message.optString("text").take(1_800)))
                    } else {
                        sendData(JSONObject()
                            .put("type", "session.commentary.append")
                            .put("event_id", "jarvis_result_${UUID.randomUUID().toString().replace("-", "")}")
                            .put("delegation_id", delegationId)
                            .put("content", message.optString("text").take(1_800)))
                    }
                    return
                }
                val requestId = message.optString("requestId")
                val callId = pendingCalls.remove(requestId) ?: return
                val status = message.optString("status", if (message.optBoolean("error", false)) "failed" else "completed")
                message.optJSONObject("data")?.optString("planId")?.takeIf { it.isNotBlank() }?.let { planId ->
                    if (status == "accepted") pendingPlanId = planId else pendingPlanId = null
                }
                val output = JSONObject()
                    .put("text", message.optString("text"))
                    .put("error", message.optBoolean("error", false))
                    .put("status", message.optString("status", if (message.optBoolean("error", false)) "failed" else "completed"))
                    .put("verified", message.optBoolean("verified", false))
                    .put("toolId", message.optString("toolId"))
                message.optJSONObject("data")?.let { output.put("data", it) }
                if (callId.isNotBlank()) {
                    sendData(JSONObject().put("type", "response.item.create").put("item", JSONObject()
                        .put("type", "function_call_output").put("call_id", callId).put("output", output.toString())))
                    sendData(JSONObject().put("type", "response.create"))
                }
            }
            "live_error" -> {
                val code = message.optString("code", "live_network")
                if (code == "live_network") connectionLost(message.optString("message", JarvisLiveI18n.tr(context, "live_unavailable")))
                else fail(code, message.optString("message", JarvisLiveI18n.tr(context, "live_unavailable")))
            }
            "live_close_request" -> requestGracefulClose(message.optString("reason", "hub_request"))
            "live_idle_warning" -> state(if (paused) "paused" else "active", reason = message.optString("message", JarvisLiveI18n.tr(context, "idle_warning")))
            "live_idle_timeout" -> requestGracefulClose("idle_timeout")
            "live_pong" -> Unit
        }
    }

    private fun createPeer(webSocket: WebSocket) {
        if (closed || closing) return
        val generation = peerGeneration
        try {
            pendingOfferSocket = webSocket
            pendingOfferSdp = null
            if (factory == null) {
                configureAudio()
                PeerConnectionFactory.initialize(
                    PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions(),
                )
                audioModule = JavaAudioDeviceModule.builder(context)
                    .setUseHardwareAcousticEchoCanceler(true)
                    .setUseHardwareNoiseSuppressor(true)
                    .createAudioDeviceModule()
                factory = PeerConnectionFactory.builder()
                    .setAudioDeviceModule(audioModule!!)
                    .createPeerConnectionFactory()
            }
            val configuration = PeerConnection.RTCConfiguration(
                listOf(PeerConnection.IceServer.builder("stun:stun.l.google.com:19302").createIceServer()),
            )
            peer = factory?.createPeerConnection(configuration, observer(webSocket, generation))
                ?: throw IllegalStateException(JarvisLiveI18n.tr(context, "peer_unavailable"))
            audioSource = factory!!.createAudioSource(MediaConstraints())
            microphone = factory!!.createAudioTrack(
                "jarvis-live-microphone",
                audioSource,
            ) ?: throw IllegalStateException(JarvisLiveI18n.tr(context, "microphone_unavailable"))
            peer?.addTrack(microphone, listOf("jarvis-live-stream"))
            dataChannel = peer?.createDataChannel("oai-events", DataChannel.Init())
                ?: throw IllegalStateException(JarvisLiveI18n.tr(context, "data_channel_unavailable"))
            dataChannel?.registerObserver(dataObserver(webSocket, generation))
            peer?.createOffer(object : SdpObserver {
                override fun onCreateSuccess(description: SessionDescription?) {
                    postPeerEvent(webSocket, generation) {
                        if (description == null) { fail("live_invalid_offer", JarvisLiveI18n.tr(context, "sdp_offer_empty")); return@postPeerEvent }
                        peer?.setLocalDescription(NoOpSdpObserver(), description)
                        pendingOfferSocket = webSocket
                        pendingOfferSdp = description.description
                        sendPendingOfferIfReady()
                    }
                }
                override fun onSetSuccess() = Unit
                override fun onCreateFailure(error: String?) {
                    postPeerEvent(webSocket, generation) { fail("live_invalid_offer", error ?: JarvisLiveI18n.tr(context, "sdp_offer_failed")) }
                }
                override fun onSetFailure(error: String?) = Unit
            }, MediaConstraints())
        } catch (error: Exception) {
            fail("live_native_unavailable", error.message ?: JarvisLiveI18n.tr(context, "webrtc_init_failed"))
        }
    }

    private fun sendPendingOfferIfReady() {
        val webSocket = pendingOfferSocket ?: return
        val sdp = pendingOfferSdp ?: return
        if (closed || socket !== webSocket || peer?.iceGatheringState() != PeerConnection.IceGatheringState.COMPLETE) return
        pendingOfferSdp = null
        pendingOfferSocket = null
        val completeSdp = peer?.localDescription?.description ?: sdp
        webSocket.send(JSONObject().put("t", "live_offer").put("liveSessionId", liveSessionId).put("sdp", completeSdp).toString())
    }

    private fun dataObserver(webSocket: WebSocket, generation: Long) = object : DataChannel.Observer {
        override fun onBufferedAmountChange(previousAmount: Long) = Unit
        override fun onStateChange() = Unit
        override fun onMessage(buffer: DataChannel.Buffer) {
            if (buffer.binary) return
            // WebRTC owns the buffer only for the duration of this callback; copy before posting.
            val bytes = ByteArray(buffer.data.remaining())
            buffer.data.get(bytes)
            postPeerEvent(webSocket, generation) {
                handleLiveEvent(webSocket, runCatching { JSONObject(String(bytes, StandardCharsets.UTF_8)) }.getOrNull())
            }
        }
    }

    private fun handleLiveEvent(webSocket: WebSocket, event: JSONObject?) {
        if (event == null) return
        if (handleResponsesToolCall(webSocket, event)) return
        if (event.optString("type") == "error") {
            fail("live_provider_unavailable", event.optJSONObject("error")?.optString("message") ?: JarvisLiveI18n.tr(context, "provider_error"))
            return
        }
        if (event.optString("type") == "session.closed") {
            providerClosed = true
            finishGracefulClose("provider_closed", true)
            return
        }
        when (event.optString("type")) {
            "input_audio_buffer.speech_started" -> { inputTranscript.clear(); notifyActivity() }
            "session.input_transcript.delta" -> {
                inputTranscript.append(event.optString("delta"))
                if (inputTranscript.length > 12_000) inputTranscript.delete(0, inputTranscript.length - 12_000)
                scheduleTypedConfirmation()
                notifyActivity()
            }
            "session.output_transcript.delta", "response.output_audio_transcript.delta", "response.audio_transcript.delta", "response.done" -> notifyActivity()
            "session.delegation.created" -> {
                notifyActivity()
                val delegation = event.optJSONObject("delegation") ?: return
                val delegationId = delegation.optString("id")
                if (delegation.optString("target", "client") == "client" && delegationId.isNotBlank()) scheduleDelegation(webSocket, delegationId)
            }
        }
    }

    /** Bridges a Responses-delegation function call back through the Hub-owned executor. */
    private fun handleResponsesToolCall(webSocket: WebSocket, event: JSONObject): Boolean {
        val envelope = if (event.optString("type") == "response.event") event.optJSONObject("event") ?: return false else event
        if (envelope.optString("type") != "response.output_item.done") return false
        val item = envelope.optJSONObject("item") ?: return false
        if (item.optString("type") != "function_call") return false
        val callId = item.optString("call_id")
        val toolId = item.optString("name")
        if (callId.isBlank() || toolId.isBlank()) return false
        val arguments = runCatching { JSONObject(item.optString("arguments", "{}")) }.getOrElse { JSONObject() }
        val requestId = "live_${UUID.randomUUID().toString().replace("-", "")}".take(64)
        val utterance = inputTranscript.toString().trim().take(20_000)
        pendingCalls[requestId] = callId
        val sent = webSocket.send(JSONObject()
            .put("t", "live_tool_call")
            .put("liveSessionId", liveSessionId)
            .put("requestId", requestId)
            .put("callId", callId)
            .put("toolId", toolId)
            .put("arguments", arguments)
            .put("utterance", utterance)
            .toString())
        if (!sent) {
            pendingCalls.remove(requestId)
            sendData(JSONObject().put("type", "response.item.create").put("item", JSONObject()
                .put("type", "function_call_output").put("call_id", callId).put("output", JSONObject()
                    .put("text", "O Hub está desconectado. Tente novamente em instantes.")
                    .put("status", "failed").put("error", true).toString())))
            sendData(JSONObject().put("type", "response.create"))
        }
        notifyActivity()
        return true
    }

    private fun scheduleTypedConfirmation() {
        if (pendingPlanId == null) return
        confirmationRunnable?.let(reconnectHandler::removeCallbacks)
        val job = Runnable {
            confirmationRunnable = null
            if (closed || socket == null) return@Runnable
            val text = inputTranscript.toString().trim()
            inputTranscript.clear()
            if (text.isBlank()) return@Runnable
            val requestId = "live_${UUID.randomUUID().toString().replace("-", "")}".take(64)
            val delegationId = "jarvis_confirm_${UUID.randomUUID().toString().replace("-", "")}".take(180)
            typedConfirmationDelegations += delegationId
            pendingDelegations[requestId] = delegationId
            val sent = socket?.send(JSONObject()
                .put("t", "live_delegation")
                .put("liveSessionId", liveSessionId)
                .put("requestId", requestId)
                .put("delegationId", delegationId)
                .put("text", text.take(20_000))
                .toString()) == true
            if (!sent) {
                pendingDelegations.remove(requestId)
                typedConfirmationDelegations.remove(delegationId)
                sendData(JSONObject()
                    .put("type", "session.thinking.append")
                    .put("event_id", "jarvis_confirm_error_${UUID.randomUUID().toString().replace("-", "")}")
                    .put("delegation_id", JSONObject.NULL)
                    .put("content", "O Hub está desconectado; não confirmei nenhuma ação."))
            }
        }
        confirmationRunnable = job
        reconnectHandler.postDelayed(job, 700)
    }

    private fun scheduleDelegation(webSocket: WebSocket, delegationId: String) {
        if (delegationJobs.containsKey(delegationId)) return
        sendData(JSONObject()
            .put("type", "session.thinking.append")
            .put("event_id", "jarvis_thinking_${UUID.randomUUID().toString().replace("-", "")}")
            .put("delegation_id", delegationId)
            .put("content", ""))
        val job = Runnable {
            delegationJobs.remove(delegationId)
            if (closed || socket !== webSocket) return@Runnable
            val text = inputTranscript.toString().trim()
            inputTranscript.clear()
            if (text.isBlank()) {
                sendData(JSONObject()
                    .put("type", "session.commentary.append")
                    .put("event_id", "jarvis_result_${UUID.randomUUID().toString().replace("-", "")}")
                    .put("delegation_id", delegationId)
                    .put("content", "Não consegui entender o pedido. Pode repetir?"))
                return@Runnable
            }
            val requestId = "live_${UUID.randomUUID().toString().replace("-", "")}"
            pendingDelegations[requestId] = delegationId
            webSocket.send(JSONObject()
                .put("t", "live_delegation")
                .put("liveSessionId", liveSessionId)
                .put("requestId", requestId)
                .put("delegationId", delegationId)
                .put("text", text.take(20_000))
                .toString())
        }
        delegationJobs[delegationId] = job
        reconnectHandler.postDelayed(job, 250)
    }

    private fun cancelDelegationJobs() {
        delegationJobs.values.forEach(reconnectHandler::removeCallbacks)
        delegationJobs.clear()
    }

    private fun sendData(event: JSONObject) {
        val channel = dataChannel ?: return
        if (channel.state() != DataChannel.State.OPEN) return
        channel.send(DataChannel.Buffer(ByteBuffer.wrap(event.toString().toByteArray(StandardCharsets.UTF_8)), false))
    }

    private fun notifyActivity() {
        val now = System.currentTimeMillis()
        if (now - lastActivityAt < 750L) return
        lastActivityAt = now
        socket?.send(JSONObject().put("t", "live_activity").put("liveSessionId", liveSessionId).toString())
    }

    private fun observer(webSocket: WebSocket, generation: Long) = object : PeerConnection.Observer {
        override fun onSignalingChange(newState: PeerConnection.SignalingState?) = Unit
        override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState?) {
            if (newState == PeerConnection.IceConnectionState.FAILED || newState == PeerConnection.IceConnectionState.DISCONNECTED) {
                postPeerEvent(webSocket, generation) { connectionLost("ice_${newState.name.lowercase()}") }
            }
        }
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState?) {
            if (newState == PeerConnection.IceGatheringState.COMPLETE) {
                postPeerEvent(webSocket, generation) { sendPendingOfferIfReady() }
            }
        }
        override fun onIceCandidate(candidate: org.webrtc.IceCandidate?) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out org.webrtc.IceCandidate>?) = Unit
        override fun onAddStream(stream: MediaStream?) {
            val track = stream?.audioTracks?.firstOrNull()
            postPeerEvent(webSocket, generation) {
                remoteAudio = track
                remoteAudio?.setEnabled(!paused)
            }
        }
        override fun onRemoveStream(stream: MediaStream?) {
            val tracks = stream?.audioTracks?.toList().orEmpty()
            postPeerEvent(webSocket, generation) {
                if (remoteAudio in tracks) remoteAudio = null
            }
        }
        override fun onDataChannel(dataChannel: DataChannel?) = Unit
        override fun onRenegotiationNeeded() = Unit
        override fun onAddTrack(receiver: RtpReceiver?, mediaStreams: Array<out MediaStream>?) {
            val track = receiver?.track() as? AudioTrack
            postPeerEvent(webSocket, generation) {
                remoteAudio = track
                remoteAudio?.setEnabled(!paused)
            }
        }
    }

    private fun configureAudio() {
        audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        oldAudioMode = audioManager!!.mode
        oldSpeakerphone = audioManager!!.isSpeakerphoneOn
        audioManager!!.mode = AudioManager.MODE_IN_COMMUNICATION
        audioManager!!.isSpeakerphoneOn = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setOnAudioFocusChangeListener(audioFocusListener)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .build()
            audioManager!!.requestAudioFocus(audioFocusRequest!!)
        } else {
            @Suppress("DEPRECATION")
            audioManager!!.requestAudioFocus(audioFocusListener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        }
    }

    private fun restoreAudio() {
        val manager = audioManager ?: return
        manager.mode = oldAudioMode
        manager.isSpeakerphoneOn = oldSpeakerphone
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) audioFocusRequest?.let { manager.abandonAudioFocusRequest(it) }
        audioManager = null
        audioFocusRequest = null
    }

    private fun fail(code: String, reason: String) {
        if (closed) return
        close("error", notify = false, acknowledge = true)
        state("error", code, reason.take(240))
    }

    private fun state(value: String, errorCode: String? = null, reason: String? = null) {
        onState(value, errorCode, reason)
    }

    private fun toWebSocketUrl(hubUrl: String): String {
        val base = if (hubUrl.startsWith("https://")) "wss://" + hubUrl.removePrefix("https://") else "ws://" + hubUrl.removePrefix("http://")
        return "$base/"
    }
}

private class NoOpSdpObserver : SdpObserver {
    override fun onCreateSuccess(description: SessionDescription?) = Unit
    override fun onSetSuccess() = Unit
    override fun onCreateFailure(error: String?) = Unit
    override fun onSetFailure(error: String?) = Unit
}
