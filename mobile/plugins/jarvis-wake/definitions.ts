import type { PluginListenerHandle } from "@capacitor/core";

/** Languages the native text tables know; anything else is rejected by setLanguage. */
export type JarvisNativeLanguage = "pt" | "en" | "es";

/**
 * Custom Capacitor plugin contract: an on-device "Jarvis" trigger while the app is open.
 * The Android implementation uses a foreground service only as the microphone host; the app
 * lifecycle stops it when the activity is hidden, so the phone cannot silently become a second
 * always-on listener.
 *
 * This file is the TS CONTRACT + (see web.ts) a browser no-op. Android has a native implementation
 * in the app shell; iOS still needs a native audio-background implementation.
 */
export interface JarvisWakePlugin {
  /** True only where a native wake engine is built and configured for this platform. */
  isSupported(): Promise<{ supported: boolean; running?: boolean; keyword?: "jarvis"; phrase?: "Jarvis"; model?: "jarvis.onnx"; errorCode?: string; reason?: string; error?: string }>;
  /** Runtime diagnostics for settings screens / support. */
  status(): Promise<{ supported: boolean; running: boolean; keyword?: "jarvis"; phrase?: "Jarvis"; model?: "jarvis.onnx"; errorCode?: string; mode?: string; engine?: string; reason?: string; error?: string }>;
  /** Return a bounded, text-only event log for sharing with support. It never contains audio or hypotheses. */
  diagnostics(): Promise<{ text: string }>;
  /** Clear the bounded event log before reproducing a problem. */
  clearDiagnostics(): Promise<void>;
  /** Append a text-only WebView lifecycle event to the same diagnostic log. */
  recordDiagnostic(options: { event: string; detail?: string }): Promise<void>;
  /** Remember the selected Hub origin so the generic Android shell can restore Capacitor on it. */
  setHubOrigin(options: { url: string }): Promise<void>;
  /**
   * Persist the language picked in the web UI so native text (notification, channel name, errors)
   * follows it, including services started later or after a reboot. Rejects any other value.
   */
  setLanguage(options: { lang: JarvisNativeLanguage }): Promise<void>;
  /** Start the "Jarvis" trigger while the app is visible. */
  start(options?: { keyword?: "jarvis"; mode?: "disabled" | "foreground" }): Promise<void>;
  /** Stop listening and release the mic. */
  stop(): Promise<void>;
  /** Fired when the wake word is detected — the JS side then starts native GPT Live. */
  addListener(
    eventName: "wake",
    listenerFunc: (data: { at: number; heard?: string; command?: string }) => void,
  ): Promise<PluginListenerHandle> & PluginListenerHandle;
  addListener(
    eventName: "status",
    listenerFunc: (data: { supported: boolean; running: boolean; keyword?: "jarvis"; phrase?: "Jarvis"; model?: "jarvis.onnx"; errorCode?: string; permission?: string; permissionGranted?: boolean; mode?: string; error?: string }) => void,
  ): Promise<PluginListenerHandle> & PluginListenerHandle;
  removeAllListeners(): Promise<void>;
}
