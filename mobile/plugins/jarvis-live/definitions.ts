import type { PluginListenerHandle } from "@capacitor/core";

export type LivePlatform = "android" | "ios" | "web";
export type LiveState =
  | "starting"
  | "active"
  | "paused"
  | "reconnecting"
  | "stopping"
  | "stopped"
  | "error";
export type LiveErrorCode =
  | "live_disabled"
  | "live_owner_required"
  | "live_session_forbidden"
  | "live_runner_unavailable"
  | "live_already_active"
  | "live_ticket_expired"
  | "live_ticket_used"
  | "live_invalid_offer"
  | "live_realtime_unavailable"
  | "live_provider_unavailable"
  | "live_native_unavailable"
  | "live_permission_required"
  | "live_network"
  | "live_interrupted"
  | "live_invalid_command";

export interface LiveStatus {
  supported: boolean;
  state: LiveState;
  platform: LivePlatform;
  liveSessionId?: string;
  sessionId?: string;
  runnerId?: string;
  errorCode?: LiveErrorCode | string;
  reason?: string;
}

export interface LiveStartOptions {
  hubUrl: string;
  liveSessionId: string;
  ticket: string;
  resumeToken: string;
  sessionId: string;
  runnerId: string;
}

export interface JarvisLivePlugin {
  isSupported(): Promise<{ supported: boolean; reason?: string }>;
  status(): Promise<LiveStatus>;
  start(options: LiveStartOptions): Promise<LiveStatus>;
  pause(): Promise<LiveStatus>;
  resume(): Promise<LiveStatus>;
  stop(): Promise<LiveStatus>;
  addListener(
    eventName: "state",
    listenerFunc: (status: LiveStatus) => void,
  ): Promise<PluginListenerHandle>;
}
