import Foundation

/// Textos nativos visíveis do Live (erros devolvidos à UI) no idioma escolhido na UI web.
/// A tabela fica no código, e não em Localizable.strings, porque o iOS escolheria o .lproj pelo
/// idioma do aparelho e o app deixa o usuário escolher outro. Frases faladas pelo GPT Live (e o que
/// é enviado ao modelo) ficam fora de propósito: elas não são texto de interface.
enum JarvisLiveI18n {
    static let defaultsKey = "jarvis.live.lang"
    private static let languages = ["pt", "en", "es"]

    // Ordem fixa: pt, en, es.
    private static let table: [String: [String]] = [
        "live_unavailable": ["Live indisponível", "Live unavailable", "Live no disponible"],
        "invalid_hub_address": ["O endereço do Hub é inválido", "The Hub address is invalid", "La dirección del Hub no es válida"],
        "reconnect_failed": ["não consegui reconectar o Live após cinco tentativas", "couldn't reconnect Live after five attempts", "no pude reconectar el Live después de cinco intentos"],
        "sdp_answer_empty": ["resposta SDP vazia", "empty SDP answer", "respuesta SDP vacía"],
        "sdp_offer_empty": ["oferta SDP vazia", "empty SDP offer", "oferta SDP vacía"],
        "idle_warning": ["Live será encerrado por inatividade", "Live will end due to inactivity", "El Live se cerrará por inactividad"],
        "provider_error": ["GPT-Live retornou um erro", "GPT-Live returned an error", "GPT-Live devolvió un error"],
        "peer_unavailable": ["PeerConnection indisponível", "PeerConnection unavailable", "PeerConnection no disponible"],
        "data_channel_unavailable": ["Data channel WebRTC indisponível", "WebRTC data channel unavailable", "Data channel WebRTC no disponible"],
        "app_not_visible": ["O Live só pode ser iniciado com o aplicativo visível", "Live can only start while the app is visible", "El Live solo puede iniciarse con la app visible"],
        "mic_denied": ["Permissão de microfone negada. Autorize o microfone para usar o Live.", "Microphone permission denied. Allow the microphone to use Live.", "Permiso de micrófono denegado. Autoriza el micrófono para usar el Live."],
        "hub_url_scheme_host": ["hubUrl deve usar http ou https e conter um host", "hubUrl must use http or https and include a host", "hubUrl debe usar http o https e incluir un host"],
        "hub_url_origin": ["hubUrl deve ser uma origem sem caminho, query ou fragmento", "hubUrl must be an origin without path, query or fragment", "hubUrl debe ser un origen sin ruta, query ni fragmento"],
        "ticket_invalid": ["ticket inválido", "invalid ticket", "ticket no válido"],
        "resume_token_invalid": ["resumeToken inválido", "invalid resumeToken", "resumeToken no válido"],
        "field_required": ["%@ é obrigatório", "%@ is required", "%@ es obligatorio"],
        "lang_unsupported": ["Idioma não suportado: %@. Use pt, en ou es.", "Unsupported language: %@. Use pt, en or es.", "Idioma no compatible: %@. Usa pt, en o es."],
    ]

    /// Aceita pt/en/es (e variantes regionais como pt-BR); qualquer outro valor vira nil.
    static func normalize(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            .replacingOccurrences(of: "_", with: "-")
            .split(separator: "-", omittingEmptySubsequences: false).first.map { String($0) } ?? ""
        return languages.contains(value) ? value : nil
    }

    /// Ordem: idioma salvo pela UI -> idioma do aparelho (es/en) -> pt.
    static var current: String {
        if let stored = normalize(UserDefaults.standard.string(forKey: defaultsKey)) { return stored }
        let device = (Locale.preferredLanguages.first ?? "").lowercased()
        if device.hasPrefix("es") { return "es" }
        if device.hasPrefix("en") { return "en" }
        return "pt"
    }

    static func set(_ lang: String) {
        UserDefaults.standard.set(lang, forKey: defaultsKey)
    }

    static func tr(_ key: String, _ args: CVarArg...) -> String {
        guard let row = table[key] else { return key }
        let text: String
        switch current {
        case "en": text = row[1]
        case "es": text = row[2]
        default: text = row[0]
        }
        return args.isEmpty ? text : String(format: text, arguments: args)
    }
}
