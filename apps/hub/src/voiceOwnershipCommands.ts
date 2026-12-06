export type VoiceOwnershipCommand =
  | { kind: "status" }
  | { kind: "use"; deviceId: string }
  | { kind: "on" }
  | { kind: "off" }
  | { kind: "failover"; enabled: boolean }
  | { kind: "allow"; deviceId: string }
  | { kind: "revoke"; deviceId: string }
  | { kind: "priority"; deviceId: string; position: number }
  | { kind: "invalid"; input: string };

function normalizeCommandWord(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
}

/**
 * Parses the deterministic voice ownership controls shared by chat and speech. A non-command
 * returns null so ordinary user text still reaches the selected agent. A recognized prefix with
 * bad arguments returns `invalid` so a typo never becomes an unrelated model task.
 */
export function parseVoiceOwnershipCommand(input: string): VoiceOwnershipCommand | null {
  const source = input.trim();
  if (!source) return null;
  const slash = source.match(/^\/voice(?:\s+([\s\S]*))?$/i);
  const spoken = source.match(/^jarvis\s+voice(?:\s+([\s\S]*))?$/i);
  const match = slash || spoken;
  if (!match) return null;
  const rest = (match[1] || "").trim();
  if (!rest || normalizeCommandWord(rest) === "status") return { kind: "status" };
  const parts = rest.split(/\s+/);
  const command = normalizeCommandWord(parts[0]);
  if (command === "off" && parts.length === 1) return { kind: "off" };
  if ((command === "on" || command === "ligar") && parts.length === 1) return { kind: "on" };
  if (command === "use" && parts.length === 2 && /^[A-Za-z0-9_.:-]{1,160}$/.test(parts[1])) return { kind: "use", deviceId: parts[1] };
  if (command === "allow" && parts.length === 2 && /^[A-Za-z0-9_.:-]{1,160}$/.test(parts[1])) return { kind: "allow", deviceId: parts[1] };
  if ((command === "revoke" || command === "revogar") && parts.length === 2 && /^[A-Za-z0-9_.:-]{1,160}$/.test(parts[1])) return { kind: "revoke", deviceId: parts[1] };
  if (command === "failover" && parts.length === 2) {
    const value = normalizeCommandWord(parts[1]);
    if (value === "on" || value === "sim") return { kind: "failover", enabled: true };
    if (value === "off") return { kind: "failover", enabled: false };
  }
  if ((command === "priority" || command === "prioridade") && parts.length === 3 && /^[A-Za-z0-9_.:-]{1,160}$/.test(parts[1]) && /^[1-9][0-9]{0,2}$/.test(parts[2])) {
    return { kind: "priority", deviceId: parts[1], position: Number(parts[2]) };
  }
  return { kind: "invalid", input: source };
}
