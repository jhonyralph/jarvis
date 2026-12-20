package chat.jarvis.live

import android.content.Context
import java.util.Locale

/**
 * Textos nativos visíveis do Live (notificação, canal, erros devolvidos à UI) no idioma escolhido
 * na UI web. A tabela fica no código, e não em values-xx, porque o Android escolheria a pasta pelo
 * idioma do aparelho e o app deixa o usuário escolher outro. Frases faladas pelo GPT Live (e o que
 * é enviado ao modelo) ficam fora de propósito: elas não são texto de interface.
 */
internal object JarvisLiveI18n {
    const val PREFS = "jarvis_live"
    const val PREF_LANG = "lang"
    private val LANGS = listOf("pt", "en", "es")

    // Ordem fixa: pt, en, es.
    private val TABLE: Map<String, Array<String>> = mapOf(
        "notification_connecting" to arrayOf("Conectando ao Jarvis Live…", "Connecting to Jarvis Live…", "Conectando a Jarvis Live…"),
        "notification_active" to arrayOf("Live ativo · fale naturalmente", "Live on · speak naturally", "Live activo · habla con naturalidad"),
        "notification_paused" to arrayOf("Live pausado", "Live paused", "Live en pausa"),
        "notification_reconnecting" to arrayOf("Live conectando…", "Live connecting…", "Live conectando…"),
        "notification_stopping" to arrayOf("Live encerrando…", "Live ending…", "Live finalizando…"),
        "notification_ended" to arrayOf("Live encerrado", "Live ended", "Live finalizado"),
        "notification_stopped" to arrayOf("Live parado", "Live stopped", "Live detenido"),
        "action_resume" to arrayOf("Retomar", "Resume", "Reanudar"),
        "action_pause" to arrayOf("Pausar", "Pause", "Pausar"),
        "action_stop" to arrayOf("Parar", "Stop", "Detener"),
        "channel_name" to arrayOf("Jarvis Live", "Jarvis Live", "Jarvis Live"),
        "channel_description" to arrayOf("Mantém a conversa de voz do Jarvis ativa.", "Keeps the Jarvis voice conversation running.", "Mantiene activa la conversación de voz de Jarvis."),
        "options_incomplete" to arrayOf("opções nativas incompletas", "incomplete native options", "opciones nativas incompletas"),
        "reconnect_failed" to arrayOf("não consegui reconectar o Live após cinco tentativas", "couldn't reconnect Live after five attempts", "no pude reconectar el Live después de cinco intentos"),
        "sdp_answer_empty" to arrayOf("resposta SDP vazia", "empty SDP answer", "respuesta SDP vacía"),
        "sdp_offer_empty" to arrayOf("oferta SDP nativa vazia", "empty native SDP offer", "oferta SDP nativa vacía"),
        "sdp_offer_failed" to arrayOf("não consegui criar a oferta SDP", "couldn't create the SDP offer", "no pude crear la oferta SDP"),
        "live_unavailable" to arrayOf("Live indisponível", "Live unavailable", "Live no disponible"),
        "idle_warning" to arrayOf("Live será encerrado por inatividade", "Live will end due to inactivity", "El Live se cerrará por inactividad"),
        "peer_unavailable" to arrayOf("PeerConnection indisponível", "PeerConnection unavailable", "PeerConnection no disponible"),
        "microphone_unavailable" to arrayOf("microfone WebRTC indisponível", "WebRTC microphone unavailable", "micrófono WebRTC no disponible"),
        "data_channel_unavailable" to arrayOf("data channel WebRTC indisponível", "WebRTC data channel unavailable", "data channel WebRTC no disponible"),
        "webrtc_init_failed" to arrayOf("não consegui inicializar o WebRTC nativo", "couldn't initialize native WebRTC", "no pude inicializar el WebRTC nativo"),
        "provider_error" to arrayOf("GPT-Live retornou um erro", "GPT-Live returned an error", "GPT-Live devolvió un error"),
        "invalid_options" to arrayOf("Opções de Live inválidas", "Invalid Live options", "Opciones de Live no válidas"),
        "app_not_visible" to arrayOf("O Live só pode ser iniciado com o aplicativo visível", "Live can only start while the app is visible", "El Live solo puede iniciarse con la app visible"),
        "mic_denied" to arrayOf("Permissão de microfone negada. Autorize o microfone para usar o Live.", "Microphone permission denied. Allow the microphone to use Live.", "Permiso de micrófono denegado. Autoriza el micrófono para usar el Live."),
        "native_start_failed" to arrayOf("Não consegui iniciar o host nativo do Live", "Couldn't start the native Live host", "No pude iniciar el host nativo del Live"),
        "ticket_invalid" to arrayOf("ticket inválido", "invalid ticket", "ticket no válido"),
        "resume_token_invalid" to arrayOf("resumeToken inválido", "invalid resumeToken", "resumeToken no válido"),
        "hub_url_scheme" to arrayOf("hubUrl deve usar http ou https", "hubUrl must use http or https", "hubUrl debe usar http o https"),
        "hub_url_host" to arrayOf("hubUrl precisa ter um host", "hubUrl must include a host", "hubUrl debe incluir un host"),
        "hub_url_origin" to arrayOf("hubUrl deve ser uma origem", "hubUrl must be an origin", "hubUrl debe ser un origen"),
        "hub_url_query" to arrayOf("hubUrl não pode conter query ou fragmento", "hubUrl cannot contain a query or fragment", "hubUrl no puede contener query ni fragmento"),
        "field_required" to arrayOf("%s é obrigatório", "%s is required", "%s es obligatorio"),
        "lang_unsupported" to arrayOf("Idioma não suportado: %s. Use pt, en ou es.", "Unsupported language: %s. Use pt, en or es.", "Idioma no compatible: %s. Usa pt, en o es."),
    )

    /** Aceita pt/en/es (e variantes regionais como pt-BR); qualquer outro valor vira null. */
    fun normalize(raw: String?): String? {
        val value = raw?.trim()?.lowercase(Locale.ROOT)?.replace('_', '-')?.substringBefore('-') ?: return null
        return value.takeIf { it in LANGS }
    }

    /** Ordem: idioma salvo pela UI -> idioma do aparelho (es/en) -> pt. */
    fun lang(context: Context?): String {
        // runCatching: nos testes JVM o Context é um mock sem SharedPreferences; o texto não pode
        // derrubar o encerramento do Live por causa disso.
        val stored = runCatching {
            context?.getSharedPreferences(PREFS, Context.MODE_PRIVATE)?.getString(PREF_LANG, null)
        }.getOrNull()
        normalize(stored)?.let { return it }
        val device = runCatching { Locale.getDefault().language }.getOrNull().orEmpty()
        return if (device == "es" || device == "en") device else "pt"
    }

    fun setLang(context: Context, lang: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(PREF_LANG, lang).apply()
    }

    fun tr(context: Context?, key: String, vararg args: Any?): String {
        val row = TABLE[key] ?: return key
        val text = when (lang(context)) {
            "en" -> row[1]
            "es" -> row[2]
            else -> row[0]
        }
        return if (args.isEmpty()) text else String.format(Locale.ROOT, text, *args)
    }
}
