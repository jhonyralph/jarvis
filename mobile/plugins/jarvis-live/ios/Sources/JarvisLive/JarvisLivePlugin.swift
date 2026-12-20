import AVFoundation
import Capacitor
import Foundation
import UIKit

@objc(JarvisLivePlugin)
public final class JarvisLivePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "JarvisLivePlugin"
    public let jsName = "JarvisLive"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isSupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLanguage", returnType: CAPPluginReturnPromise),
    ]

    private var runtime: JarvisLiveRuntime?
    private var currentStatus: JarvisLiveStatus = .stopped

    @objc public func isSupported(_ call: CAPPluginCall) {
        call.resolve(["supported": true])
    }

    @objc public func status(_ call: CAPPluginCall) {
        call.resolve(currentStatus.payload)
    }

    @objc public func start(_ call: CAPPluginCall) {
        guard UIApplication.shared.applicationState == .active else {
            call.reject(JarvisLiveI18n.tr("app_not_visible"), "live_native_unavailable")
            return
        }
        do {
            let options = try JarvisLiveOptions(call: call)
            requestMicrophonePermission { [weak self] granted in
                guard let self else { return }
                guard granted else {
                    call.reject(JarvisLiveI18n.tr("mic_denied"), "live_permission_required")
                    return
                }
                self.begin(options, call: call)
            }
        } catch {
            call.reject(error.localizedDescription, "live_invalid_command", error)
        }
    }

    // A UI web chama isto ao abrir e a cada troca de idioma. Persistir em UserDefaults (e não só em
    // memória) garante que um Live iniciado depois, ou após reabrir o app, já use o idioma escolhido.
    @objc public func setLanguage(_ call: CAPPluginCall) {
        let raw = call.getString("lang") ?? ""
        guard let lang = JarvisLiveI18n.normalize(raw) else {
            call.reject(JarvisLiveI18n.tr("lang_unsupported", raw), "live_invalid_command")
            return
        }
        JarvisLiveI18n.set(lang)
        call.resolve()
    }

    @objc public func pause(_ call: CAPPluginCall) {
        runtime?.pause()
        call.resolve(currentStatus.payload)
    }

    @objc public func resume(_ call: CAPPluginCall) {
        runtime?.resume()
        call.resolve(currentStatus.payload)
    }

    @objc public func stop(_ call: CAPPluginCall) {
        runtime?.stop()
        if runtime == nil {
            currentStatus = .stopped
            notifyListeners("state", data: currentStatus.payload, retainUntilConsumed: true)
        }
        call.resolve(currentStatus.payload)
    }

    private func requestMicrophonePermission(completion: @escaping (Bool) -> Void) {
        let audio = AVAudioSession.sharedInstance()
        switch audio.recordPermission {
        case .granted:
            completion(true)
        case .denied:
            completion(false)
        case .undetermined:
            audio.requestRecordPermission { granted in
                DispatchQueue.main.async { completion(granted) }
            }
        @unknown default:
            completion(false)
        }
    }

    private func begin(_ options: JarvisLiveOptions, call: CAPPluginCall) {
        runtime?.close(reason: "replaced", announceStopped: false)
        runtime = nil
        let next = JarvisLiveRuntime(options: options) { [weak self] status in
            guard let self else { return }
            self.currentStatus = status
            self.notifyListeners("state", data: status.payload, retainUntilConsumed: true)
            if status.state == "stopped" || status.state == "error" {
                self.runtime = nil
            }
        }
        runtime = next
        currentStatus = JarvisLiveStatus(
            state: "starting",
            liveSessionId: options.liveSessionId,
            sessionId: options.sessionId,
            runnerId: options.runnerId
        )
        notifyListeners("state", data: currentStatus.payload, retainUntilConsumed: true)
        call.resolve(currentStatus.payload)
        next.start()
    }
}

struct JarvisLiveOptions {
    let hubURL: URL
    let liveSessionId: String
    let ticket: String
    let resumeToken: String
    let sessionId: String
    let runnerId: String

    init(call: CAPPluginCall) throws {
        let rawHub = (call.getString("hubUrl") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parsed = URL(string: rawHub), let scheme = parsed.scheme?.lowercased(), ["http", "https"].contains(scheme), parsed.host != nil else {
            throw JarvisLivePluginError.invalid(JarvisLiveI18n.tr("hub_url_scheme_host"))
        }
        guard parsed.path.isEmpty || parsed.path == "/", parsed.query == nil, parsed.fragment == nil else {
            throw JarvisLivePluginError.invalid(JarvisLiveI18n.tr("hub_url_origin"))
        }
        self.hubURL = parsed
        self.liveSessionId = try Self.required(call.getString("liveSessionId"), name: "liveSessionId")
        self.ticket = try Self.required(call.getString("ticket"), name: "ticket")
        self.resumeToken = try Self.required(call.getString("resumeToken"), name: "resumeToken")
        self.sessionId = try Self.required(call.getString("sessionId"), name: "sessionId")
        self.runnerId = try Self.required(call.getString("runnerId"), name: "runnerId")
        guard (16...512).contains(ticket.count) else { throw JarvisLivePluginError.invalid(JarvisLiveI18n.tr("ticket_invalid")) }
        guard (16...512).contains(resumeToken.count) else { throw JarvisLivePluginError.invalid(JarvisLiveI18n.tr("resume_token_invalid")) }
    }

    private static func required(_ value: String?, name: String) throws -> String {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else {
            throw JarvisLivePluginError.invalid(JarvisLiveI18n.tr("field_required", name))
        }
        return value
    }
}

enum JarvisLivePluginError: LocalizedError {
    case invalid(String)

    var errorDescription: String? {
        switch self {
        case .invalid(let message): return message
        }
    }
}

struct JarvisLiveStatus {
    let state: String
    var liveSessionId: String?
    var sessionId: String?
    var runnerId: String?
    var errorCode: String?
    var reason: String?

    static let stopped = JarvisLiveStatus(state: "stopped")

    init(state: String, liveSessionId: String? = nil, sessionId: String? = nil, runnerId: String? = nil, errorCode: String? = nil, reason: String? = nil) {
        self.state = state
        self.liveSessionId = liveSessionId
        self.sessionId = sessionId
        self.runnerId = runnerId
        self.errorCode = errorCode
        self.reason = reason
    }

    var payload: [String: Any] {
        var result: [String: Any] = ["supported": true, "state": state, "platform": "ios"]
        if let liveSessionId { result["liveSessionId"] = liveSessionId }
        if let sessionId { result["sessionId"] = sessionId }
        if let runnerId { result["runnerId"] = runnerId }
        if let errorCode { result["errorCode"] = errorCode }
        if let reason { result["reason"] = reason }
        return result
    }
}
