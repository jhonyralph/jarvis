import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket from "ws";

const pExecFile = promisify(execFile);

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<ReturnType<typeof createServer>>((resolveServer, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveServer(server));
  })));
  const ports = servers.map((server) => {
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  });
  await Promise.all(servers.map((server) => new Promise<void>((resolveClose) => server.close(() => resolveClose()))));
  return ports;
}

async function stop(pid?: number): Promise<void> {
  if (!pid) return;
  try {
    if (process.platform === "win32") await pExecFile("taskkill", ["/pid", String(pid), "/T", "/F"]);
    else process.kill(-pid, "SIGTERM");
  } catch (error) {
    if (process.platform === "win32" && typeof (error as NodeJS.ErrnoException)?.code === "string") {
      try { process.kill(pid, "SIGKILL"); } catch { /* processo já terminou */ }
    }
  }
}

async function waitHealth(port: number): Promise<void> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch { /* subindo */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error("Hub não ficou saudável");
}

async function openSocket(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolveOpen, reject) => { ws.once("open", () => resolveOpen()); ws.once("error", reject); });
  return ws;
}

async function closeSocket(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolveClose) => {
    ws.once("close", () => setTimeout(resolveClose, 100));
    try { ws.close(); } catch { resolveClose(); }
  });
}

async function nextFrame(ws: WebSocket, predicate: (frame: any) => boolean, timeout = 10_000): Promise<any> {
  const seen: any[] = [];
  return await new Promise<any>((resolveFrame, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMessage);
      reject(new Error(`frame Android não chegou a tempo: ${JSON.stringify(seen.slice(-6))}`));
    }, timeout);
    const onMessage = (raw: WebSocket.RawData) => {
      let frame: any;
      try { frame = JSON.parse(raw.toString()); } catch { return; }
      seen.push(frame);
      if (!predicate(frame)) return;
      clearTimeout(timer);
      ws.off("message", onMessage);
      resolveFrame(frame);
    };
    ws.on("message", onMessage);
  });
}

async function adminVoice(port: number, command: string): Promise<any> {
  const response = await fetch(`http://127.0.0.1:${port}/admin/voice`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command: `/voice ${command}` }),
  });
  assert.equal(response.ok, true, `admin /voice falhou: ${command}`);
  return await response.json();
}

test("Android normal usa o lease único e não volta a escutar enquanto o app está oculto", { timeout: 90_000 }, async () => {
  const root = resolve(import.meta.dirname, "../../..");
  const home = mkdtempSync(join(tmpdir(), "jarvis-wake-android-"));
  const [port, adminPort] = await freePorts(2);
  let hubPid: number | undefined;
  try {
    const hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], {
      cwd: root,
      detached: process.platform !== "win32",
      stdio: "ignore",
      env: { ...process.env, JARVIS_PORT: String(port), JARVIS_ADMIN_PORT: String(adminPort), JARVIS_HOME: home, JARVIS_AUTH: "off", JARVIS_AGENT: "mock", JARVIS_ENABLE_MOCK: "1" },
    });
    hubPid = hub.pid;
    await waitHealth(port);

    const android = await openSocket(`ws://127.0.0.1:${port}/`);
    try {
      const registeredPromise = nextFrame(android, (frame) => frame.t === "voice_ownership_state" && frame.devices?.some((device: any) => device.deviceId === "android:test-phone"));
      android.send(JSON.stringify({ t: "wake_hello", kind: "android", deviceId: "android:test-phone", label: "Telefone de teste", capabilities: { wake: true, capture: true, foregroundOnly: true, realtimeClient: false } }));
      const registered = await registeredPromise;
      const device = registered.devices.find((candidate: any) => candidate.deviceId === "android:test-phone");
      assert.equal(device.kind, "android");
      assert.equal(device.authorized, false);

      await adminVoice(adminPort, "allow android:test-phone");
      const offerPromise = nextFrame(android, (frame) => frame.t === "voice_lease_offer");
      await adminVoice(adminPort, "use android:test-phone");
      const offer = await offerPromise;

      // The app can be hidden or lose microphone permission after receiving the offer but before
      // the native start promise resolves. That refusal must drain the offered lease immediately;
      // it must not wait for the TTL or leave a second activation window behind.
      const preAckRevokePromise = nextFrame(android, (frame) => frame.t === "voice_lease_revoke");
      android.send(JSON.stringify({ t: "voice_visibility", leaseId: offer.lease.leaseId, epoch: offer.lease.epoch, visible: false }));
      const preAckRevoke = await preAckRevokePromise;
      const preAckStoppedPromise = nextFrame(android, (frame) => frame.t === "voice_ownership_state" && !frame.state?.activeLease);
      android.send(JSON.stringify({ t: "voice_lease_ack", leaseId: preAckRevoke.leaseId, epoch: preAckRevoke.epoch, state: "draining" }));
      await preAckStoppedPromise;

      const retryOfferPromise = nextFrame(android, (frame) => frame.t === "voice_lease_offer");
      android.send(JSON.stringify({ t: "wake_hello", kind: "android", deviceId: "android:test-phone", label: "Telefone de teste", capabilities: { wake: true, capture: true, foregroundOnly: true, realtimeClient: false } }));
      const retryOffer = await retryOfferPromise;
      const activePromise = nextFrame(android, (frame) => frame.t === "wake_state" && frame.listener?.online === 1 && frame.listener?.active === 1 && frame.listener?.connected === 1 && frame.ownership?.activeLease?.state === "active");
      android.send(JSON.stringify({ t: "voice_lease_ack", leaseId: retryOffer.lease.leaseId, epoch: retryOffer.lease.epoch, state: "active" }));
      await activePromise;

      const revokePromise = nextFrame(android, (frame) => frame.t === "voice_lease_revoke");
      android.send(JSON.stringify({ t: "voice_visibility", leaseId: retryOffer.lease.leaseId, epoch: retryOffer.lease.epoch, visible: false }));
      const revoke = await revokePromise;
      const stoppedPromise = nextFrame(android, (frame) => frame.t === "voice_ownership_state" && !frame.state?.activeLease);
      android.send(JSON.stringify({ t: "voice_lease_ack", leaseId: revoke.leaseId, epoch: revoke.epoch, state: "draining" }));
      const stopped = await stoppedPromise;
      assert.equal(stopped.state.desiredDeviceId, "android:test-phone", "a escolha permanece mesmo com o app oculto");
      await new Promise((resolveWait) => setTimeout(resolveWait, 350));
      const hiddenState = await (await fetch(`http://127.0.0.1:${adminPort}/admin/voice`)).json() as any;
      assert.equal(hiddenState.state?.activeLease, undefined, "o telefone oculto não pode reacquirir o lease sozinho");

      const resumedOfferPromise = nextFrame(android, (frame) => frame.t === "voice_lease_offer");
      android.send(JSON.stringify({ t: "wake_hello", kind: "android", deviceId: "android:test-phone", label: "Telefone de teste", capabilities: { wake: true, capture: true, foregroundOnly: true, realtimeClient: false } }));
      const resumedOffer = await resumedOfferPromise;
      assert.equal(resumedOffer.lease.deviceId, "android:test-phone");
      const resumedActivePromise = nextFrame(android, (frame) => frame.t === "wake_state" && frame.listener?.online === 1 && frame.listener?.active === 1 && frame.listener?.connected === 1 && frame.ownership?.activeLease?.state === "active");
      android.send(JSON.stringify({ t: "voice_lease_ack", leaseId: resumedOffer.lease.leaseId, epoch: resumedOffer.lease.epoch, state: "active" }));
      await resumedActivePromise;
    } finally {
      await closeSocket(android);
    }
  } finally {
    await stop(hubPid);
    try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
