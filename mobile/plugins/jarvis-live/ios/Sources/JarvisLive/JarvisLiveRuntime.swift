import AVFoundation
import Foundation
import MediaPlayer
import UIKit
import WebRTC

final class JarvisLiveRuntime: NSObject {
    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory()
    }()

    private let options: JarvisLiveOptions
    private let onState: (JarvisLiveStatus) -> Void
    private let rtcAudioSession = RTCAudioSession.sharedInstance()
    private let mediaConstraints = RTCMediaConstraints(
        mandatoryConstraints: [
            kRTCMediaConstraintsOfferToReceiveAudio: kRTCMediaConstraintsValueTrue,
            kRTCMediaConstraintsOfferToReceiveVideo: kRTCMediaConstraintsValueFalse,
        ],
        optionalConstraints: nil
    )

    private lazy var urlSession: URLSession = {
        URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    }()
    private var webSocket: URLSessionWebSocketTask?
    private var peerConnection: RTCPeerConnection?
    private var dataChannel: RTCDataChannel?
    private var microphone: RTCAudioTrack?
    private var remoteAudio: RTCAudioTrack?
    private var paused = false
    private var closed = false
    private var closing = false
    private var providerClosed = false
    private var closeReason = "user"
    private var closeWorkItem: DispatchWorkItem?
    private var lastActivityAt: TimeInterval = 0
    private var reconnecting = false
    private var reconnectAttempts = 0
    private var reconnectWorkItem: DispatchWorkItem?
    private var pendingCalls: [String: String] = [:]
    private var pendingDelegations: [String: String] = [:]
    private var typedConfirmationDelegations: Set<String> = []
    private var pendingPlanId: String?
    private var confirmationWorkItem: DispatchWorkItem?
    private var delegationWorkItems: [String: DispatchWorkItem] = [:]
    private var inputTranscript = ""
    private var pendingOfferSocket: URLSessionWebSocketTask?
    private var pendingOfferSdp: String?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var remoteCommandTokens: [Any] = []
    private var audioObserverTokens: [NSObjectProtocol] = []

    init(options: JarvisLiveOptions, onState: @escaping (JarvisLiveStatus) -> Void) {
        self.options = options
        self.onState = onState
        super.init()
    }

    func start() {
        closed = false
        paused = false
        closing = false
        providerClosed = false
        closeReason = "user"
        closeWorkItem?.cancel()
        closeWorkItem = nil
        lastActivityAt = 0
        reconnecting = false
        reconnectAttempts = 0
        inputTranscript = ""
        pendingOfferSocket = nil
        pendingOfferSdp = nil
        pendingCalls.removeAll()
        pendingDelegations.removeAll()
        typedConfirmationDelegations.removeAll()
        pendingPlanId = nil
        confirmationWorkItem?.cancel()
        confirmationWorkItem = nil
        delegationWorkItems.values.forEach { $0.cancel() }
        delegationWorkItems.removeAll()
        emit(JarvisLiveStatus(state: "starting", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId))
        do {
            try configureAudio()
            installAudioObservers()
            beginBackgroundAudio()
            configureRemoteCommands()
            guard let url = webSocketURL() else { throw JarvisLiveRuntimeError.invalidURL }
            connect(ticket: options.ticket, url: url)
        } catch {
            fail(code: "live_native_unavailable", reason: error.localizedDescription)
        }
    }

    func pause() {
        guard !closed else { return }
        send(["t": "live_control", "liveSessionId": options.liveSessionId, "command": "pause"])
        paused = true
        microphone?.isEnabled = false
        remoteAudio?.isEnabled = false
        emit(JarvisLiveStatus(state: "paused", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId))
    }

    func resume() {
        guard !closed else { return }
        send(["t": "live_control", "liveSessionId": options.liveSessionId, "command": "resume"])
        paused = false
        microphone?.isEnabled = true
        remoteAudio?.isEnabled = true
        emit(JarvisLiveStatus(state: "active", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId))
    }

    func stop() {
        guard !closed else { return }
        send(["t": "live_control", "liveSessionId": options.liveSessionId, "command": "stop"])
        requestGracefulClose(reason: "user")
    }

    private func requestGracefulClose(reason: String) {
        guard !closed else { return }
        if !closing {
            closing = true
            closeReason = reason
            emit(JarvisLiveStatus(state: "stopping", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId, reason: reason))
            sendData(["type": "session.close", "event_id": "jarvis_close_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"])
        }
        closeWorkItem?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.finishGracefulClose(reason: self?.closeReason ?? reason, providerWasClosed: self?.providerClosed ?? false)
        }
        closeWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 8, execute: work)
    }

    private func finishGracefulClose(reason: String, providerWasClosed: Bool) {
        guard !closed else { return }
        closeWorkItem?.cancel()
        closeWorkItem = nil
        send(["t": "live_close_ack", "liveSessionId": options.liveSessionId, "reason": reason, "providerClosed": providerWasClosed])
        emit(JarvisLiveStatus(state: "stopped", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId, reason: reason))
        close(reason: reason, announceStopped: false)
    }

    private func connect(ticket: String?, url: URL? = nil) {
        guard !closed, let url = url ?? webSocketURL() else {
            fail(code: "live_native_unavailable", reason: JarvisLiveI18n.tr("invalid_hub_address"))
            return
        }
        let task = urlSession.webSocketTask(with: url)
        webSocket = task
        task.resume()
        if ticket == nil { emit(JarvisLiveStatus(state: "reconnecting", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId)) }
    }

    private func receive(from task: URLSessionWebSocketTask) {
        task.receive { [weak self, weak task] result in
            guard let self, let task, !self.closed, self.webSocket === task else { return }
            switch result {
            case .success(.string(let text)):
                self.handleHubMessage(text, from: task)
            case .success(.data(let data)):
                if let text = String(data: data, encoding: .utf8) { self.handleHubMessage(text, from: task) }
            case .failure(let error):
                self.connectionLost(error.localizedDescription, task: task)
            @unknown default:
                self.connectionLost("mensagem WebSocket desconhecida", task: task)
            }
            if !self.closed, self.webSocket === task { self.receive(from: task) }
        }
    }

    private func connectionLost(_ reason: String, task: URLSessionWebSocketTask? = nil) {
        guard !closed, !reconnecting, task == nil || webSocket === task else { return }
        if closing {
            finishGracefulClose(reason: reason, providerWasClosed: providerClosed)
            return
        }
        reconnecting = true
        webSocket?.cancel(with: .goingAway, reason: reason.data(using: .utf8))
        webSocket = nil
        disposePeer()
        pendingCalls.removeAll()
        pendingDelegations.removeAll()
        delegationWorkItems.values.forEach { $0.cancel() }
        delegationWorkItems.removeAll()
        emit(JarvisLiveStatus(state: "reconnecting", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId, reason: reason))
        if reconnectAttempts >= 5 {
            fail(code: "live_network", reason: JarvisLiveI18n.tr("reconnect_failed"))
            return
        }
        let delay: TimeInterval = [1.0, 2.0, 4.0, 8.0, 10.0][min(reconnectAttempts, 4)]
        reconnectAttempts += 1
        reconnectWorkItem?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.closed else { return }
            self.reconnectWorkItem = nil
            self.reconnecting = false
            self.connect(ticket: nil)
        }
        reconnectWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func handleHubMessage(_ text: String, from task: URLSessionWebSocketTask) {
        guard
            let data = text.data(using: .utf8),
            let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
            let type = message["t"] as? String
        else { return }

        switch type {
        case "live_auth_ok":
            disposePeer()
            reconnecting = false
            reconnectAttempts = 0
            createPeerConnection()
        case "live_answer":
            guard let sdp = message["sdp"] as? String, !sdp.isEmpty else {
                fail(code: "live_invalid_offer", reason: JarvisLiveI18n.tr("sdp_answer_empty"))
                return
            }
            let answer = RTCSessionDescription(type: .answer, sdp: sdp)
            peerConnection?.setRemoteDescription(answer) { [weak self] error in
                if let error { self?.fail(code: "live_invalid_offer", reason: error.localizedDescription) }
            }
            if paused { send(["t": "live_control", "liveSessionId": options.liveSessionId, "command": "pause"]) }
        case "live_state":
            let state = message["state"] as? String ?? "starting"
            if state == "paused" {
                paused = true
                microphone?.isEnabled = false
                remoteAudio?.isEnabled = false
            } else if state == "active" {
                microphone?.isEnabled = !paused
                remoteAudio?.isEnabled = !paused
            } else if state == "stopping" {
                requestGracefulClose(reason: message["reason"] as? String ?? "hub_request")
            } else if state == "stopped" || state == "error" {
                if state == "error" {
                    emit(JarvisLiveStatus(
                        state: "error",
                        liveSessionId: options.liveSessionId,
                        sessionId: options.sessionId,
                        runnerId: options.runnerId,
                        reason: message["reason"] as? String
                    ))
                }
                close(reason: message["reason"] as? String ?? state, announceStopped: false)
            }
            if !closed {
                emit(JarvisLiveStatus(
                    state: state,
                    liveSessionId: options.liveSessionId,
                    sessionId: options.sessionId,
                    runnerId: options.runnerId,
                    reason: message["reason"] as? String
                ))
            }
        case "live_reply":
            if let delegationId = message["delegationId"] as? String, !delegationId.isEmpty {
                let typedConfirmation = typedConfirmationDelegations.remove(delegationId) != nil
                pendingDelegations = pendingDelegations.filter { $0.value != delegationId }
                if typedConfirmation {
                    pendingPlanId = nil
                    sendData([
                        "type": "session.thinking.append",
                        "event_id": "jarvis_confirm_result_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))",
                        "delegation_id": NSNull(),
                        "content": String((message["text"] as? String ?? "").prefix(1_800)),
                    ])
                } else {
                    sendData([
                        "type": "session.commentary.append",
                        "event_id": "jarvis_result_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))",
                        "delegation_id": delegationId,
                        "content": String((message["text"] as? String ?? "").prefix(1_800)),
                    ])
                }
                return
            }
            guard let requestId = message["requestId"] as? String else { return }
            guard let callId = pendingCalls.removeValue(forKey: requestId), !callId.isEmpty else { return }
            var output: [String: Any] = [
                "text": message["text"] as? String ?? "",
                "error": message["error"] as? Bool ?? false,
                "status": message["status"] as? String ?? ((message["error"] as? Bool ?? false) ? "failed" : "completed"),
                "verified": message["verified"] as? Bool ?? false,
                "toolId": message["toolId"] as? String ?? "",
            ]
            if let data = message["data"] as? [String: Any] {
                output["data"] = data
                if let planId = data["planId"] as? String, !planId.isEmpty {
                    pendingPlanId = output["status"] as? String == "accepted" ? planId : nil
                }
            }
            sendData([
                "type": "response.item.create",
                "item": [
                    "type": "function_call_output",
                    "call_id": callId,
                    "output": jsonString(output),
                ],
            ])
            sendData(["type": "response.create"])
        case "live_error":
            let code = message["code"] as? String ?? "live_network"
            if code == "live_network" { connectionLost(message["message"] as? String ?? JarvisLiveI18n.tr("live_unavailable"), task: task) }
            else { fail(code: code, reason: message["message"] as? String ?? JarvisLiveI18n.tr("live_unavailable")) }
        case "live_close_request":
            requestGracefulClose(reason: message["reason"] as? String ?? "hub_request")
        case "live_idle_warning":
            emit(JarvisLiveStatus(state: paused ? "paused" : "active", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId, reason: message["message"] as? String ?? JarvisLiveI18n.tr("idle_warning")))
        case "live_idle_timeout":
            requestGracefulClose(reason: "idle_timeout")
        case "live_pong":
            break
        default:
            break
        }
    }

    private func createPeerConnection() {
        guard !closed else { return }
        guard let currentTask = webSocket else { return }
        do {
            let configuration = RTCConfiguration()
            configuration.iceServers = [RTCIceServer(urlStrings: ["stun:stun.l.google.com:19302"])]
            configuration.continualGatheringPolicy = .gatherContinually
            let constraints = RTCMediaConstraints(
                mandatoryConstraints: nil,
                optionalConstraints: ["DtlsSrtpKeyAgreement": kRTCMediaConstraintsValueTrue]
            )
            let peer = Self.factory.peerConnection(with: configuration, constraints: constraints, delegate: self)
            peerConnection = peer
            let audioSource = Self.factory.audioSource(with: RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil))
            let track = Self.factory.audioTrack(with: audioSource, trackId: "jarvis-live-microphone")
            microphone = track
            let localStream = Self.factory.mediaStream(withStreamId: "jarvis-live-stream")
            localStream.addAudioTrack(track)
            peer.add(localStream)
            let channelConfig = RTCDataChannelConfiguration()
            let channel = peer.dataChannel(forLabel: "oai-events", configuration: channelConfig)
            dataChannel = channel
            channel.delegate = self
            peer.offer(for: mediaConstraints) { [weak self, weak peer] description, error in
                guard let self, let peer, !self.closed else { return }
                if let error { self.fail(code: "live_invalid_offer", reason: error.localizedDescription); return }
                guard let description else { self.fail(code: "live_invalid_offer", reason: JarvisLiveI18n.tr("sdp_offer_empty")); return }
                peer.setLocalDescription(description) { [weak self] localError in
                    guard let self, !self.closed else { return }
                    if let localError { self.fail(code: "live_invalid_offer", reason: localError.localizedDescription); return }
                    guard self.webSocket === currentTask else { return }
                    self.pendingOfferSocket = currentTask
                    self.pendingOfferSdp = description.sdp
                    self.sendPendingOfferIfReady()
                }
            }
        } catch {
            fail(code: "live_native_unavailable", reason: error.localizedDescription)
        }
    }

    private func sendPendingOfferIfReady() {
        guard let socket = pendingOfferSocket,
              let offeredSdp = pendingOfferSdp,
              socket === webSocket,
              !closed,
              peerConnection?.iceGatheringState == .complete else { return }
        pendingOfferSocket = nil
        pendingOfferSdp = nil
        send(["t": "live_offer", "liveSessionId": options.liveSessionId, "sdp": peerConnection?.localDescription?.sdp ?? offeredSdp])
    }

    private func handleLiveEvent(_ data: Data) {
        guard let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        if handleResponsesToolCall(event) { return }
        if event["type"] as? String == "error" {
            let error = event["error"] as? [String: Any]
            fail(code: "live_provider_unavailable", reason: error?["message"] as? String ?? JarvisLiveI18n.tr("provider_error"))
            return
        }
        if event["type"] as? String == "session.closed" {
            providerClosed = true
            finishGracefulClose(reason: "provider_closed", providerWasClosed: true)
            return
        }
        switch event["type"] as? String {
        case "input_audio_buffer.speech_started":
            inputTranscript = ""
            notifyActivity()
        case "session.input_transcript.delta":
            inputTranscript += event["delta"] as? String ?? ""
            if inputTranscript.count > 12_000 { inputTranscript = String(inputTranscript.suffix(12_000)) }
            scheduleTypedConfirmation()
            notifyActivity()
        case "session.output_transcript.delta", "response.output_audio_transcript.delta", "response.audio_transcript.delta", "response.done":
            notifyActivity()
        case "session.delegation.created":
            notifyActivity()
            guard let delegation = event["delegation"] as? [String: Any],
                  (delegation["target"] as? String ?? "client") == "client",
                  let delegationId = delegation["id"] as? String, !delegationId.isEmpty else { return }
            scheduleDelegation(delegationId)
        default:
            break
        }
    }

    /** Bridges a Responses-delegation function call back through the Hub-owned executor. */
    private func handleResponsesToolCall(_ event: [String: Any]) -> Bool {
        let envelope: [String: Any]
        if event["type"] as? String == "response.event" {
            guard let nested = event["event"] as? [String: Any] else { return false }
            envelope = nested
        } else {
            envelope = event
        }
        guard envelope["type"] as? String == "response.output_item.done",
              let item = envelope["item"] as? [String: Any],
              item["type"] as? String == "function_call",
              let callId = item["call_id"] as? String, !callId.isEmpty,
              let toolId = item["name"] as? String, !toolId.isEmpty else { return false }

        var arguments: [String: Any] = [:]
        if let raw = item["arguments"] as? String,
           let data = raw.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            arguments = parsed
        } else if let parsed = item["arguments"] as? [String: Any] {
            arguments = parsed
        }
        let requestId = "live_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
        let utterance = String(inputTranscript.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20_000))
        pendingCalls[requestId] = callId
        send([
            "t": "live_tool_call", "liveSessionId": options.liveSessionId,
            "requestId": requestId, "callId": callId, "toolId": toolId, "arguments": arguments,
            "utterance": utterance,
        ])
        notifyActivity()
        return true
    }

    private func scheduleTypedConfirmation() {
        guard pendingPlanId != nil else { return }
        confirmationWorkItem?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.closed, self.webSocket != nil else { return }
            let text = self.inputTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
            self.inputTranscript = ""
            guard !text.isEmpty else { return }
            let requestId = "live_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
            let delegationId = "jarvis_confirm_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
            self.typedConfirmationDelegations.insert(delegationId)
            self.pendingDelegations[requestId] = delegationId
            self.send([
                "t": "live_delegation", "liveSessionId": self.options.liveSessionId,
                "requestId": requestId, "delegationId": delegationId, "text": String(text.prefix(20_000)),
            ])
        }
        confirmationWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.7, execute: work)
    }

    private func scheduleDelegation(_ delegationId: String) {
        guard delegationWorkItems[delegationId] == nil else { return }
        sendData([
            "type": "session.thinking.append",
            "event_id": "jarvis_thinking_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))",
            "delegation_id": delegationId,
            "content": "",
        ])
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.closed else { return }
            self.delegationWorkItems.removeValue(forKey: delegationId)
            let text = self.inputTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
            self.inputTranscript = ""
            guard !text.isEmpty else {
                self.sendData([
                    "type": "session.commentary.append",
                    "event_id": "jarvis_result_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))",
                    "delegation_id": delegationId,
                    "content": "Não consegui entender o pedido. Pode repetir?",
                ])
                return
            }
            let requestId = "live_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
            self.pendingDelegations[requestId] = delegationId
            self.send([
                "t": "live_delegation", "liveSessionId": self.options.liveSessionId,
                "requestId": requestId, "delegationId": delegationId, "text": String(text.prefix(20_000)),
            ])
        }
        delegationWorkItems[delegationId] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
    }

    private func sendData(_ object: [String: Any]) {
        guard let channel = dataChannel, channel.readyState == .open else { return }
        channel.sendData(RTCDataBuffer(data: jsonData(object), isBinary: false))
    }

    private func notifyActivity() {
        let now = Date().timeIntervalSince1970
        if now - lastActivityAt < 0.75 { return }
        lastActivityAt = now
        send(["t": "live_activity", "liveSessionId": options.liveSessionId])
    }

    private func send(_ object: [String: Any]) {
        guard let socket = webSocket, !closed else { return }
        socket.send(.string(jsonString(object))) { [weak self] error in
            guard let self, let currentSocket = self.webSocket, currentSocket === socket, !self.closed else { return }
            if let error { self.connectionLost(error.localizedDescription, task: socket) }
        }
    }

    private func configureAudio() throws {
        rtcAudioSession.lockForConfiguration()
        defer { rtcAudioSession.unlockForConfiguration() }
        try rtcAudioSession.setCategory(AVAudioSession.Category.playAndRecord.rawValue)
        try rtcAudioSession.setMode(AVAudioSession.Mode.voiceChat.rawValue)
        try rtcAudioSession.setActive(true)
        try rtcAudioSession.overrideOutputAudioPort(.speaker)
    }

    private func installAudioObservers() {
        let center = NotificationCenter.default
        audioObserverTokens.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] note in
            guard let self, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .began {
                self.paused = true
                self.microphone?.isEnabled = false
                self.remoteAudio?.isEnabled = false
                self.send(["t": "live_control", "liveSessionId": self.options.liveSessionId, "command": "pause"])
                self.emit(JarvisLiveStatus(state: "paused", liveSessionId: self.options.liveSessionId, sessionId: self.options.sessionId, runnerId: self.options.runnerId, reason: "audio_interrupted"))
            } else {
                try? self.configureAudio()
                self.emit(JarvisLiveStatus(state: "paused", liveSessionId: self.options.liveSessionId, sessionId: self.options.sessionId, runnerId: self.options.runnerId, reason: "audio_interruption_ended"))
            }
        })
        audioObserverTokens.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] note in
            guard let self, !self.closed else { return }
            try? self.configureAudio()
            guard !self.paused else { return }
            self.emit(JarvisLiveStatus(state: "reconnecting", liveSessionId: self.options.liveSessionId, sessionId: self.options.sessionId, runnerId: self.options.runnerId, reason: "audio_route_changed"))
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                guard let self, !self.closed, !self.paused else { return }
                self.emit(JarvisLiveStatus(state: "active", liveSessionId: self.options.liveSessionId, sessionId: self.options.sessionId, runnerId: self.options.runnerId, reason: "audio_route_ready"))
            }
            _ = note
        })
        audioObserverTokens.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] _ in
            guard let self, !self.closed else { return }
            self.connectionLost("audio_media_services_reset")
        })
    }

    private func removeAudioObservers() {
        let center = NotificationCenter.default
        audioObserverTokens.forEach { center.removeObserver($0) }
        audioObserverTokens.removeAll()
    }

    private func restoreAudio() {
        rtcAudioSession.lockForConfiguration()
        defer { rtcAudioSession.unlockForConfiguration() }
        try? rtcAudioSession.setActive(false)
    }

    private func beginBackgroundAudio() {
        guard backgroundTask == .invalid else { return }
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Jarvis Live") { [weak self] in
            self?.backgroundTask = .invalid
        }
    }

    private func endBackgroundAudio() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    private func configureRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        remoteCommandTokens.append(center.pauseCommand.addTarget { [weak self] _ in self?.pause(); return .success })
        remoteCommandTokens.append(center.playCommand.addTarget { [weak self] _ in self?.resume(); return .success })
        remoteCommandTokens.append(center.stopCommand.addTarget { [weak self] _ in self?.stop(); return .success })
        center.pauseCommand.isEnabled = true
        center.playCommand.isEnabled = true
        center.stopCommand.isEnabled = true
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [MPMediaItemPropertyTitle: "Jarvis Live", MPMediaItemPropertyArtist: "Jarvis"]
    }

    private func removeRemoteCommands() {
        let center = MPRemoteCommandCenter.shared()
        remoteCommandTokens.forEach { token in
            center.pauseCommand.removeTarget(token)
            center.playCommand.removeTarget(token)
            center.stopCommand.removeTarget(token)
        }
        remoteCommandTokens.removeAll()
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    private func disposePeer() {
        pendingOfferSocket = nil
        pendingOfferSdp = nil
        dataChannel?.delegate = nil
        dataChannel?.close()
        peerConnection?.close()
        peerConnection = nil
        dataChannel = nil
        microphone = nil
        remoteAudio = nil
    }

    func close(reason: String, announceStopped: Bool) {
        guard !closed else { return }
        closed = true
        closeWorkItem?.cancel()
        closeWorkItem = nil
        reconnectWorkItem?.cancel()
        reconnectWorkItem = nil
        confirmationWorkItem?.cancel()
        confirmationWorkItem = nil
        pendingCalls.removeAll()
        pendingDelegations.removeAll()
        typedConfirmationDelegations.removeAll()
        pendingPlanId = nil
        delegationWorkItems.values.forEach { $0.cancel() }
        delegationWorkItems.removeAll()
        inputTranscript = ""
        disposePeer()
        webSocket?.cancel(with: .normalClosure, reason: reason.data(using: .utf8))
        webSocket = nil
        removeAudioObservers()
        removeRemoteCommands()
        restoreAudio()
        endBackgroundAudio()
        closing = false
        if announceStopped {
            emit(JarvisLiveStatus(state: "stopped", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId, reason: reason))
        }
    }

    private func fail(code: String, reason: String) {
        guard !closed else { return }
        if !options.liveSessionId.isEmpty {
            send(["t": "live_close_ack", "liveSessionId": options.liveSessionId, "reason": "error", "providerClosed": providerClosed])
        }
        emit(JarvisLiveStatus(state: "error", liveSessionId: options.liveSessionId, sessionId: options.sessionId, runnerId: options.runnerId, errorCode: code, reason: String(reason.prefix(240))))
        close(reason: "error", announceStopped: false)
    }

    private func emit(_ status: JarvisLiveStatus) {
        DispatchQueue.main.async { [onState] in onState(status) }
    }

    private func webSocketURL() -> URL? {
        var components = URLComponents(url: options.hubURL, resolvingAgainstBaseURL: false)
        components?.scheme = options.hubURL.scheme?.lowercased() == "https" ? "wss" : "ws"
        components?.path = "/"
        components?.query = nil
        components?.fragment = nil
        return components?.url
    }

    private func jsonData(_ object: [String: Any]) -> Data {
        (try? JSONSerialization.data(withJSONObject: object, options: [])) ?? Data("{}".utf8)
    }

    private func jsonString(_ object: [String: Any]) -> String {
        String(data: jsonData(object), encoding: .utf8) ?? "{}"
    }
}

private enum JarvisLiveRuntimeError: LocalizedError {
    case invalidURL
    case peerUnavailable
    case dataChannelUnavailable

    var errorDescription: String? {
        switch self {
        case .invalidURL: return JarvisLiveI18n.tr("invalid_hub_address")
        case .peerUnavailable: return JarvisLiveI18n.tr("peer_unavailable")
        case .dataChannelUnavailable: return JarvisLiveI18n.tr("data_channel_unavailable")
        }
    }
}

extension JarvisLiveRuntime: URLSessionWebSocketDelegate {
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        if reconnecting {
            send(["t": "live_resume", "liveSessionId": options.liveSessionId, "resumeToken": options.resumeToken])
        } else {
            send(["t": "live_auth", "ticket": options.ticket])
        }
        receive(from: webSocketTask)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard !closed, webSocket === webSocketTask else { return }
        connectionLost(String(data: reason ?? Data(), encoding: .utf8) ?? "socket do Hub fechado", task: webSocketTask)
    }
}

extension JarvisLiveRuntime: RTCPeerConnectionDelegate {
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {
        remoteAudio = stream.audioTracks.first
        remoteAudio?.isEnabled = !paused
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {
        if let remoteAudio, stream.audioTracks.contains(where: { $0 === remoteAudio }) { self.remoteAudio = nil }
    }
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        if newState == .failed || newState == .disconnected {
            connectionLost("ice_\(newState)")
        }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {
        if newState == .complete { sendPendingOfferIfReady() }
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
        dataChannel.delegate = self
        self.dataChannel = dataChannel
    }
}

extension JarvisLiveRuntime: RTCDataChannelDelegate {
    func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {}
    func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        handleLiveEvent(buffer.data)
    }
}
