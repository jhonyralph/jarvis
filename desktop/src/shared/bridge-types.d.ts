// Contract for window.jarvis — the feature-detected bridge the Hub-served web UI reads.
// Mirrors docs/specs/DSK-01-12-desktop-design-mode.md §4.1–§4.2 plus the persistent isolated
// browser and workspace directory picker.

export interface JarvisBridge {
  /** "browser" is the implicit shell when window.jarvis is absent. */
  shell: "electron" | "capacitor" | "browser"
  /** Semver of the desktop/ shell. */
  shellVersion: string
  /** Version of THIS bridge contract; the UI degrades gracefully across mismatches (LEI 11). */
  bridgeVersion: 1
  /** What THIS shell actually implements — the UI gates features on these. */
  capabilities: {
    designMode: boolean
    autoUpdate: boolean
    jarvisBrowser: boolean
    voiceWidget?: boolean
  }
  /** Present in Electron; callers still feature-detect it for browser/Capacitor shells. */
  browser?: BrowserBridge
  files?: FilesBridge
  /** Floating voice bubble + global shortcut (desktop/src/widget). The page stays the owner of the conversation. */
  voice?: { presence(state: string): void; onToggle(cb: () => void): () => void }
  /**
   * Tell the shell which language the user picked in the web UI, so the NATIVE text (tray, menus,
   * dialogs, notifications, Hub-address screen) follows it. Persisted in userData/preferences.json.
   * IPC channel: "jarvis:lang:set". Optional: callers feature-detect (`window.jarvis?.setLanguage?.(lang)`).
   */
  setLanguage?(lang: JarvisLang): Promise<SetLanguageResult>
}

export type JarvisLang = "pt" | "en" | "es"

export type SetLanguageResult =
  /** `changed` is false when it already was that language; `persisted` is false if the disk write failed. */
  | { ok: true; lang: JarvisLang; changed: boolean; persisted: boolean }
  /** Anything outside pt/en/es (e.g. "pt-BR") is rejected and nothing changes. */
  | { ok: false; error: string }

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Design Mode surface (Phase 1). The renderer (the Hub-served web UI) owns the <webview> element and
 * passes its `webContentsId` (from `webview.getWebContentsId()`); main resolves the guest WebContents
 * and does the privileged work. This deviates from the spec's `openPreview`-returns-pageId sketch
 * because main cannot create a renderer DOM element — the renderer creates the <webview>, the bridge
 * only operates on it.
 */
export interface BrowserBridge {
  /** Open a URL in the persistent, isolated Jarvis browser profile. */
  openJarvisBrowser(url: string): Promise<{ ok: boolean; error?: string }>
  /** Arm/disarm the element picker overlay in the guest. */
  setGrabMode(webContentsId: number, on: boolean): Promise<void>
  /** Resolves with the selection on the next click; rejects on cancel/Escape. */
  awaitGrabSelection(webContentsId: number): Promise<GrabSelection>
  /** Crop a PNG of the selected element rect (captured in main). */
  captureSelectionScreenshot(
    webContentsId: number,
    rect: Rect,
  ): Promise<{ pngDataUrl: string } | { unavailable: true }>
  cancelGrab(webContentsId: number): Promise<void>
  /** Best-effort Chrome DevTools Protocol JS/CSS coverage for the current preview page. */
  startCoverage?(webContentsId: number): Promise<{ ok: boolean; error?: string }>
  stopCoverage?(webContentsId: number): Promise<{
    js?: Array<{ url?: string; ranges?: unknown[]; functions?: unknown[] }>
    css?: Array<{ styleSheetId?: string; startOffset?: number; endOffset?: number; used?: boolean }>
    scripts?: Array<{ url?: string; sourceMapURL?: string; startLine?: number; endLine?: number }>
    unsupported?: boolean
    error?: string
  }>
}

export interface FilesBridge {
  chooseDirectory(): Promise<string>
}

export interface GrabSelection {
  url: string
  viewport: { w: number; h: number; dpr: number }
  rect: Rect
  /** outerHTML sanitized (script-stripped), budgeted (<=4KB). */
  htmlSnippet: string
  computedStyles: Record<string, string>
  matchedCssRules?: Array<{ selector: string; href: string; cssText: string }>
  selector: string
  domPath: string
  sourceRef?: { file: string; line: number; column: number; framework: string }
  components?: string[]
  a11y?: { role?: string; name?: string; ariaAttributes?: Record<string, string> }
  nearbyText?: string
  /** How many fields were redacted by a secret pattern (LEI 7). */
  redactions: number
}

declare global {
  interface Window {
    jarvis?: JarvisBridge
  }
}
