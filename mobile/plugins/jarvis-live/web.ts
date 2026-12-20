import { WebPlugin } from "@capacitor/core";
import type {
  JarvisLivePlugin,
  LiveLanguage,
  LiveStartOptions,
  LiveStatus,
} from "./definitions";

const WEB_STATUS: LiveStatus = {
  supported: false,
  state: "stopped",
  platform: "web",
  reason: "Jarvis Live nativo só está disponível no Android ou iOS",
};

export class JarvisLiveWeb extends WebPlugin implements JarvisLivePlugin {
  async isSupported(): Promise<{ supported: boolean; reason?: string }> {
    return { supported: false, reason: WEB_STATUS.reason };
  }

  async setLanguage(_options: { lang: LiveLanguage }): Promise<void> {
    /* no-op on web: there is no native text to translate */
  }

  async status(): Promise<LiveStatus> {
    return { ...WEB_STATUS };
  }

  async start(_options: LiveStartOptions): Promise<LiveStatus> {
    throw this.unavailable(WEB_STATUS.reason || "Jarvis Live nativo indisponível");
  }

  async pause(): Promise<LiveStatus> {
    throw this.unavailable(WEB_STATUS.reason || "Jarvis Live nativo indisponível");
  }

  async resume(): Promise<LiveStatus> {
    throw this.unavailable(WEB_STATUS.reason || "Jarvis Live nativo indisponível");
  }

  async stop(): Promise<LiveStatus> {
    return { ...WEB_STATUS };
  }
}
