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
                    JarvisLiveEvents.broadcast(this, "error", liveSessionId, sessionId, runnerId, "live_invalid_command", "opções nativas incompletas")
                    stopSelf()
                    return START_NOT_STICKY
                }
                startForegroundCompat(notification("Conectando ao Jarvis Live…", "pause"))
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
            "active" -> "Live ativo · fale naturalmente"
            "paused" -> "Live pausado"
            "reconnecting", "starting" -> "Live conectando…"
            "error" -> "Live encerrado${reason?.let { " · $it" } ?: ""}"
        else -> "Live parado"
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
            .addAction(0, if (toggle == "resume") "Retomar" else "Pausar", toggleAction)
            .addAction(0, "Parar", stop)
            .build()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Jarvis Live", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Mantém a conversa de voz do Jarvis ativa."
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            },
        )
    }
}

private class LiveRuntime(
    private val context: Context,
    private val onState: (state: String, errorCode: String?, reason: String?) -> Unit,
) {
    private var socket: WebSocket? = null
    private var client: OkHttpClient? = null
    private var factory: PeerConnectionFactory? = null
    private var audioModule: JavaAudioDeviceModule? = null
    private var peer: PeerConnection? = null
    private var dataChannel: DataChannel? = null
    private var microphone: AudioTrack? = null
    private var remoteAudio: AudioTrack? = null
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
    private val pendingCalls = mutableMapOf<String, String>()
    private val reconnectHandler = Handler(Looper.getMainLooper())
    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (closed) return@OnAudioFocusChangeListener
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
        state("starting")
        connect(ticket)
    }

    private fun connect(ticket: String?) {
        if (closed) return
        val request = Request.Builder().url(toWebSocketUrl(hubUrl)).build()
        client = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()
        socket = client!!.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (closed || socket !== webSocket) return
                val message = if (ticket != null) {
                    JSONObject().put("t", "live_auth").put("ticket", ticket)
                } else {
                    JSONObject().put("t", "live_resume").put("liveSessionId", liveSessionId).put("resumeToken", resumeToken)
                }
                webSocket.send(message.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (!closed && socket === webSocket) handleHubMessage(webSocket, text)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!closed && socket === webSocket) connectionLost(t.message ?: "socket do Hub falhou")
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!closed && socket === webSocket) connectionLost(reason.ifBlank { "socket do Hub fechado" })
            }
        })
    }

    private fun connectionLost(reason: String) {
        if (closed || reconnecting) return
        reconnecting = true
        val oldSocket = socket
        socket = null
        runCatching { oldSocket?.close(1001, reason.take(120)) }
        disposePeer()
        pendingCalls.clear()
        state("reconnecting", reason)
        if (reconnectAttempts >= 5) {
            fail("live_network", "não consegui reconectar o Live após cinco tentativas")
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
        if (closed) return
        socket?.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "pause").toString())
        paused = true
        microphone?.setEnabled(false)
        remoteAudio?.setEnabled(false)
        state("paused")
    }

    fun resume() {
        if (closed) return
        socket?.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "resume").toString())
        paused = false
        microphone?.setEnabled(true)
        remoteAudio?.setEnabled(true)
        state("active")
    }

    fun stop() {
        if (closed) return
        socket?.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "stop").toString())
        close("user")
    }

    fun close(reason: String, notify: Boolean = true) {
        if (closed) return
        closed = true
        reconnectRunnable?.let(reconnectHandler::removeCallbacks)
        reconnectRunnable = null
        pendingCalls.clear()
        disposePeer()
        runCatching { audioModule?.release() }
        runCatching { factory?.dispose() }
        runCatching { socket?.close(1000, reason.take(120)) }
        runCatching { client?.dispatcher?.executorService?.shutdown() }
        restoreAudio()
        socket = null
        audioModule = null
        factory = null
        if (notify && (reason == "user" || reason == "service_destroy" || reason == "replaced")) state("stopped", reason = reason)
    }

    private fun disposePeer() {
        runCatching { dataChannel?.close() }
        runCatching { peer?.close() }
        runCatching { microphone?.dispose() }
        runCatching { remoteAudio?.dispose() }
        dataChannel = null
        peer = null
        microphone = null
        remoteAudio = null
    }

    private fun handleHubMessage(webSocket: WebSocket, text: String) {
        val message = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (message.optString("t")) {
            "live_auth_ok" -> {
                reconnectAttempts = 0
                disposePeer()
                reconnecting = false
                createPeer(webSocket)
            }
            "live_answer" -> {
                val sdp = message.optString("sdp")
                if (sdp.isBlank()) fail("live_invalid_offer", "resposta SDP vazia")
                else {
                    peer?.setRemoteDescription(NoOpSdpObserver(), SessionDescription(SessionDescription.Type.ANSWER, sdp))
                    if (paused) webSocket.send(JSONObject().put("t", "live_control").put("liveSessionId", liveSessionId).put("command", "pause").toString())
                }
            }
            "live_state" -> {
                val next = message.optString("state", "starting")
                when (next) {
                    "paused" -> { paused = true; microphone?.setEnabled(false); remoteAudio?.setEnabled(false) }
                    "active" -> {
                        microphone?.setEnabled(!paused)
                        remoteAudio?.setEnabled(!paused)
                    }
                    "stopped", "error" -> close(message.optString("reason", next))
                }
                if (!closed) state(next, reason = message.optString("reason").takeIf { it.isNotBlank() })
            }
            "live_reply" -> {
                val requestId = message.optString("requestId")
                val callId = pendingCalls.remove(requestId) ?: return
                val output = JSONObject()
                    .put("text", message.optString("text"))
                    .put("error", message.optBoolean("error", false))
                if (callId.isNotBlank()) {
                    sendData(JSONObject().put("type", "conversation.item.create").put("item", JSONObject()
                        .put("type", "function_call_output").put("call_id", callId).put("output", output.toString())))
                    sendData(JSONObject().put("type", "response.create"))
                }
            }
            "live_error" -> {
                val code = message.optString("code", "live_network")
                if (code == "live_network") connectionLost(message.optString("message", "Live indisponível"))
                else fail(code, message.optString("message", "Live indisponível"))
            }
            "live_pong" -> Unit
        }
    }

    private fun createPeer(webSocket: WebSocket) {
        if (closed) return
        try {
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
            peer = factory?.createPeerConnection(configuration, observer())
                ?: throw IllegalStateException("PeerConnection indisponível")
            microphone = factory!!.createAudioTrack(
                "jarvis-live-microphone",
                factory!!.createAudioSource(MediaConstraints()),
            ) ?: throw IllegalStateException("microfone WebRTC indisponível")
            peer?.addTrack(microphone, listOf("jarvis-live-stream"))
            dataChannel = peer?.createDataChannel("oai-events", DataChannel.Init())
                ?: throw IllegalStateException("data channel WebRTC indisponível")
            dataChannel?.registerObserver(dataObserver(webSocket))
            peer?.createOffer(object : SdpObserver {
                override fun onCreateSuccess(description: SessionDescription?) {
                    if (description == null) { fail("live_invalid_offer", "oferta SDP nativa vazia"); return }
                    if (closed || socket !== webSocket) return
                    peer?.setLocalDescription(NoOpSdpObserver(), description)
                    webSocket.send(JSONObject().put("t", "live_offer").put("liveSessionId", liveSessionId).put("sdp", description.description).toString())
                }
                override fun onSetSuccess() = Unit
                override fun onCreateFailure(error: String?) { fail("live_invalid_offer", error ?: "não consegui criar a oferta SDP") }
                override fun onSetFailure(error: String?) = Unit
            }, MediaConstraints())
        } catch (error: Exception) {
            fail("live_native_unavailable", error.message ?: "não consegui inicializar o WebRTC nativo")
        }
    }

    private fun dataObserver(webSocket: WebSocket) = object : DataChannel.Observer {
        override fun onBufferedAmountChange(previousAmount: Long) = Unit
        override fun onStateChange() {
            if (dataChannel?.state() == DataChannel.State.OPEN) sendSessionUpdate()
        }
        override fun onMessage(buffer: DataChannel.Buffer) {
            val bytes = ByteArray(buffer.data.remaining())
            buffer.data.get(bytes)
            handleRealtimeEvent(webSocket, runCatching { JSONObject(String(bytes, StandardCharsets.UTF_8)) }.getOrNull())
        }
    }

    private fun sendSessionUpdate() {
        val parameters = JSONObject()
            .put("type", "object")
            .put("properties", JSONObject().put("text", JSONObject()
                .put("type", "string")
                .put("description", "O pedido completo do usuário em português do Brasil.")))
            .put("required", org.json.JSONArray().put("text"))
            .put("additionalProperties", false)
        val tool = JSONObject()
            .put("type", "function")
            .put("name", "jarvis_request")
            .put("description", "Encaminha qualquer pergunta, consulta ou pedido do usuário ao Jarvis.")
            .put("parameters", parameters)
        val session = JSONObject()
            .put("type", "realtime")
            .put("instructions", "Você é o Jarvis. Converse em português do Brasil, seja direto e útil. Para qualquer pergunta, consulta ou ação, use sempre a ferramenta jarvis_request e aguarde o resultado.")
            .put("output_modalities", org.json.JSONArray().put("audio"))
            .put("audio", JSONObject().put("input", JSONObject().put("turn_detection", JSONObject()
                .put("type", "server_vad").put("threshold", 0.5).put("prefix_padding_ms", 300)
                .put("silence_duration_ms", 650).put("create_response", true).put("interrupt_response", true)))
                .put("output", JSONObject().put("voice", "marin")))
            .put("tools", org.json.JSONArray().put(tool))
            .put("tool_choice", "auto")
        sendData(JSONObject().put("type", "session.update").put("session", session))
    }

    private fun handleRealtimeEvent(webSocket: WebSocket, event: JSONObject?) {
        if (event == null) return
        if (event.optString("type") == "error") {
            fail("live_realtime_unavailable", event.optJSONObject("error")?.optString("message") ?: "Realtime retornou um erro")
            return
        }
        if (event.optString("type") != "response.function_call_arguments.done" ||
            event.optString("name") != "jarvis_request") return
        val arguments = runCatching { JSONObject(event.optString("arguments", "{}")) }.getOrNull() ?: JSONObject()
        val text = arguments.optString("text").trim()
        val callId = event.optString("call_id")
        if (text.isBlank() || callId.isBlank()) return
        val requestId = "live_${UUID.randomUUID().toString().replace("-", "")}"
        pendingCalls[requestId] = callId
        webSocket.send(JSONObject()
            .put("t", "live_tool_call")
            .put("liveSessionId", liveSessionId)
            .put("requestId", requestId)
            .put("callId", callId)
            .put("text", text.take(20_000))
            .toString())
    }

    private fun sendData(event: JSONObject) {
        val channel = dataChannel ?: return
        if (channel.state() != DataChannel.State.OPEN) return
        channel.send(DataChannel.Buffer(ByteBuffer.wrap(event.toString().toByteArray(StandardCharsets.UTF_8)), false))
    }

    private fun observer() = object : PeerConnection.Observer {
        override fun onSignalingChange(newState: PeerConnection.SignalingState?) = Unit
        override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState?) {
            if (newState == PeerConnection.IceConnectionState.FAILED || newState == PeerConnection.IceConnectionState.DISCONNECTED) {
                if (!closed) connectionLost("ice_${newState?.name?.lowercase() ?: "unknown"}")
            }
        }
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState?) = Unit
        override fun onIceCandidate(candidate: org.webrtc.IceCandidate?) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out org.webrtc.IceCandidate>?) = Unit
        override fun onAddStream(stream: MediaStream?) {
            remoteAudio = stream?.audioTracks?.firstOrNull()
            remoteAudio?.setEnabled(!paused)
        }
        override fun onRemoveStream(stream: MediaStream?) {
            val current = remoteAudio
            if (current != null && stream?.audioTracks?.contains(current) == true) remoteAudio = null
        }
        override fun onDataChannel(dataChannel: DataChannel?) = Unit
        override fun onRenegotiationNeeded() = Unit
        override fun onAddTrack(receiver: RtpReceiver?, mediaStreams: Array<out MediaStream>?) {
            remoteAudio = receiver?.track() as? AudioTrack
            remoteAudio?.setEnabled(!paused)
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
        state("error", code, reason.take(240))
        close("error")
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
