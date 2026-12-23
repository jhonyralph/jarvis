import {
  GPT_LIVE_ACTIVE_USD_PER_MINUTE,
  GPT_LIVE_MODEL,
  GPT_LIVE_STANDBY_USD_PER_MINUTE,
} from "./liveApi.js";
import type { LiveSessionRecord } from "./liveSession.js";

export interface GPTLiveUsageSnapshot {
  liveSessionId: string;
  state: LiveSessionRecord["state"];
  model: string;
  openedAt: number;
  measuredAt: number;
  durationMs: number;
  standbyEstimateUsd: number;
  activeEstimateUsd: number;
  standbyUsdPerMinute: number;
  activeUsdPerMinute: number;
  estimateKind: "duration_range";
  creditStatus: "unavailable";
}

/**
 * Produces the Hub-owned usage view for a live session. The provider's account balance is not part
 * of the WebRTC session contract, so this intentionally returns a duration range instead of a fake
 * balance or a falsely precise bill.
 */
export function gptLiveUsageSnapshot(record: LiveSessionRecord, measuredAt = Date.now()): GPTLiveUsageSnapshot {
  const at = Number.isFinite(measuredAt) ? measuredAt : Date.now();
  const openedAt = Number.isFinite(record.openedAt) ? record.openedAt : at;
  const durationMs = Math.max(0, at - openedAt);
  const minutes = durationMs / 60_000;
  return {
    liveSessionId: record.liveSessionId,
    state: record.state,
    model: GPT_LIVE_MODEL,
    openedAt,
    measuredAt: at,
    durationMs,
    standbyEstimateUsd: minutes * GPT_LIVE_STANDBY_USD_PER_MINUTE,
    activeEstimateUsd: minutes * GPT_LIVE_ACTIVE_USD_PER_MINUTE,
    standbyUsdPerMinute: GPT_LIVE_STANDBY_USD_PER_MINUTE,
    activeUsdPerMinute: GPT_LIVE_ACTIVE_USD_PER_MINUTE,
    estimateKind: "duration_range",
    creditStatus: "unavailable",
  };
}

/** The ledger stores the conservative standby baseline, never a provider-confirmed charge. */
export function gptLiveLedgerUsage(snapshot: GPTLiveUsageSnapshot) {
  return {
    costUsd: snapshot.standbyEstimateUsd,
    costKind: "estimated_api_equivalent" as const,
    source: "GPT-Live duration estimate (standby baseline; account credit unavailable)",
    model: snapshot.model,
  };
}
