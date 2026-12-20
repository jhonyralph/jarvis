import { WebPlugin } from "@capacitor/core";
import type { JarvisNativeLanguage, JarvisWakePlugin } from "./definitions";

/**
 * Browser / no-native fallback. A plain web context can't run the native wake listener, so this is a
 * deliberate no-op that reports `supported: false`. The app degrades cleanly to foreground
 * push-to-talk voice. The real work is the native implementation.
 */
export class JarvisWakeWeb extends WebPlugin implements JarvisWakePlugin {
  async isSupported(): Promise<{ supported: boolean }> {
    return { supported: false };
  }
  async status(): Promise<{ supported: boolean; running: boolean; reason: string }> {
    return { supported: false, running: false, reason: "web_no_background_mic" };
  }
  async diagnostics(): Promise<{ text: string }> {
    return { text: "Jarvis wake diagnostic v1\nplatform=web\nevents=(native plugin unavailable)\n" };
  }
  async clearDiagnostics(): Promise<void> {
    /* no-op on web */
  }
  async recordDiagnostic(_options: { event: string; detail?: string }): Promise<void> {
    /* no-op on web */
  }
  async setHubOrigin(_options: { url: string }): Promise<void> {
    /* no-op on web */
  }
  async setLanguage(_options: { lang: JarvisNativeLanguage }): Promise<void> {
    /* no-op on web: there is no native text to translate */
  }
  async start(_options?: { keyword?: string; mode?: "disabled" | "foreground" }): Promise<void> {
    /* no-op on web */
  }
  async stop(): Promise<void> {
    /* no-op on web */
  }
}
