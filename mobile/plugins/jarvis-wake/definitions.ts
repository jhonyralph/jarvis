import type { PluginListenerHandle } from "@capacitor/core";

/**
 * Custom Capacitor plugin contract: an on-device Portuguese "Jarvis" trigger that can run while the
 * app is open or through an Android foreground service. The mode is explicit because Android's
 * background-microphone policy and battery controls differ from a normal WebView session.
 *
 * This file is the TS CONTRACT + (see web.ts) a browser no-op. Android has a native implementation
 * in the app shell; iOS still needs a native audio-background implementation.
 */
export interface JarvisWakePlugin {
  /** True only where a native wake engine is built and configured for this platform. */
  isSupported(): Promise<{ supported: boolean; running?: boolean; reason?: string; error?: string }>;
  /** Runtime diagnostics for settings screens / support. */
  status(): Promise<{ supported: boolean; running: boolean; keyword?: string; phrase?: string; mode?: string; engine?: string; reason?: string; error?: string }>;
  /** Return a bounded, text-only event log for sharing with support. It never contains audio or hypotheses. */
  diagnostics(): Promise<{ text: string }>;
  /** Clear the bounded event log before reproducing a problem. */
  clearDiagnostics(): Promise<void>;
  /** Append a text-only WebView lifecycle event to the same diagnostic log. */
  recordDiagnostic(options: { event: string; detail?: string }): Promise<void>;
  /** Remember the selected Hub origin so the generic Android shell can restore Capacitor on it. */
  setHubOrigin(options: { url: string }): Promise<void>;
  /** Start the bare "Jarvis" trigger. `foreground` is owned by the open app; `background` uses an
   * Android microphone foreground service and may require the user to exempt the app from battery saving. */
  start(options?: { keyword?: "jarvis" | string; mode?: "disabled" | "foreground" | "background" }): Promise<void>;
  /** Stop listening and release the mic. */
  stop(): Promise<void>;
  /** Fired when the wake word is detected — the JS side then starts a normal Jarvis voice capture. */
  addListener(
    eventName: "wake",
    listenerFunc: (data: { at: number; heard?: string; command?: string }) => void,
  ): Promise<PluginListenerHandle> & PluginListenerHandle;
  addListener(
    eventName: "status",
    listenerFunc: (data: { supported: boolean; running: boolean; permission?: string; permissionGranted?: boolean; mode?: string; error?: string }) => void,
  ): Promise<PluginListenerHandle> & PluginListenerHandle;
  removeAllListeners(): Promise<void>;
}
