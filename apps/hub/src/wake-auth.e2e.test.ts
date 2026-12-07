/**
 * End-to-end: a porta do wake local não pode ser "o IP é 127.0.0.1".
 *
 * O Hub roda atrás de `tailscale serve` / proxy reverso, que disca 127.0.0.1 em nome de qualquer par
 * remoto — e uma página web aberta na máquina do Hub também alcança `ws://127.0.0.1:4577`, porque
 * WebSocket não passa por CORS. Enquanto as três mensagens do wake (`wake_hello`, `wake_event` e o
 * `send` para a sessão de voz) valiam só pelo IP de origem, qualquer um dos dois injetava texto numa
 * sessão onde `!comando` executa um shell — sem login nenhum. Isto prova a correção pelo fio real:
 * sem o segredo local, o Hub trata a mensagem como qualquer outra e responde `unauth`; com ele, o
 * listener desta máquina continua funcionando como antes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import WebSocket from "ws";

const pExecFile = promisify(execFile);

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<ReturnType<typeof createServer>>((res, rej) => {
    const s = createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => res(s));
  })));
  const ports = servers.map((s) => { const a = s.address(); return typeof a === "object" && a ? a.port : 0; });
  await Promise.all(servers.map((s) => new Promise<void>((res) => s.close(() => res()))));
  return ports;
}
async function stop(pid?: number): Promise<void> { if (!pid) return; try { if (process.platform === "win32") await pExecFile("taskkill", ["/pid", String(pid), "/T", "/F"]); else process.kill(-pid, "SIGTERM"); } catch (e) {
    // Sem memória para CRIAR o taskkill (evento 2004), o erro vinha engolido e o Hub sobrevivia, prendendo
    // o arquivo de teste. Erro de spawn tem `code` em texto (ENOMEM…); aí o TerminateProcess direto do
    // `process.kill` resolve sem criar processo. Saída não-zero do taskkill (code numérico) não entra
    // aqui: o pid pode já ter sido reaproveitado. Ver packages/core/src/fixtures/stop-child.ts.
    if (process.platform === "win32" && typeof (e as NodeJS.ErrnoException)?.code === "string") { try { process.kill(pid, "SIGKILL"); } catch { /* já morreu */ } }
  } }
async function waitHealth(port: number): Promise<void> {
  const end = Date.now() + 45_000;
  while (Date.now() < end) { try { const r = await fetch(`http://127.0.0.1:${port}/health`); if (r.ok) return; } catch { /* subindo */ } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("Hub não ficou saudável");
}
async function waitVoiceLeaseGone(adminPort: number): Promise<void> {
  const end = Date.now() + 5_000;
  while (Date.now() < end) {
    try {
      const response = await fetch(`http://127.0.0.1:${adminPort}/admin/voice`);
      const body = await response.json() as { state?: { activeLease?: unknown } };
      if (!body.state?.activeLease) return;
    } catch { /* Hub is still dispatching the close event */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("o Hub não liberou o lease depois do fechamento do listener");
}
/** Abre um socket, manda UMA mensagem e devolve o primeiro frame — que é a resposta do portão. */
async function askOnce(url: string, message: unknown, timeout = 10_000): Promise<any> {
  const ws = new WebSocket(url);
  try {
    await new Promise<void>((res, rej) => { ws.once("open", () => res()); ws.once("error", rej); });
    return await new Promise<any>((res, rej) => {
      const timer = setTimeout(() => rej(new Error("nenhum frame chegou a tempo")), timeout);
      ws.on("message", (raw) => { let m: any; try { m = JSON.parse(raw.toString()); } catch { return; } clearTimeout(timer); res(m); });
      ws.on("close", () => { clearTimeout(timer); rej(new Error("socket fechado sem resposta")); });
      ws.send(JSON.stringify(message));
    });
  } finally { try { ws.close(); } catch { /* ignore */ } }
}
async function openSocket(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url);
  await new Promise<void>((res, rej) => { ws.once("open", () => res()); ws.once("error", rej); });
  return ws;
}
async function closeSocket(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolve) => {
    ws.once("close", () => setTimeout(resolve, 100));
    try { ws.close(); } catch { resolve(); }
  });
}
async function nextFrame(ws: WebSocket, predicate: (frame: any) => boolean, timeout = 10_000, label = ""): Promise<any> {
  const seen: any[] = [];
  return await new Promise<any>((res, rej) => {
    const onMessage = (raw: WebSocket.RawData) => {
      let frame: any;
      try { frame = JSON.parse(raw.toString()); } catch { return; }
      seen.push(frame);
      if (seen.length > 8) seen.shift();
      if (!predicate(frame)) return;
      clearTimeout(timer); ws.off("message", onMessage); res(frame);
    };
    const timer = setTimeout(() => { ws.off("message", onMessage); rej(new Error(`frame não chegou a tempo${label ? `: ${label}` : ""}; recebidos=${JSON.stringify(seen)}`)); }, timeout);
    ws.on("message", onMessage);
  });
}

test("wake_hello sem o segredo local cai no portão de auth; com ele, passa", { timeout: 90_000 }, async () => {
  const root = resolve(import.meta.dirname, "../../..");
  const home = mkdtempSync(join(tmpdir(), "jarvis-wake-auth-"));
  const [port, adminPort] = await freePorts(2);
  let hubPid: number | undefined;
  try {
    const hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], {
      cwd: root, detached: process.platform !== "win32", stdio: "ignore",
      // AUTH ligado de propósito: é exatamente a instalação real que o bypass furava.
      env: { ...process.env, JARVIS_PORT: String(port), JARVIS_ADMIN_PORT: String(adminPort), JARVIS_HOME: home, JARVIS_AUTH: "on", JARVIS_AGENT: "mock", JARVIS_ENABLE_MOCK: "1" },
    });
    hubPid = hub.pid;
    await waitHealth(port);

    // Este teste conecta de 127.0.0.1 — o cenário mais favorável ao atacante (é o que o proxy e a
    // página web produzem). Sem o segredo, ainda assim é tratado como desconhecido.
    const semToken = await askOnce(`ws://127.0.0.1:${port}/`, { t: "wake_hello" });
    assert.equal(semToken.t, "unauth", `esperava o portão de auth, veio ${JSON.stringify(semToken)}`);

    const injecao = await askOnce(`ws://127.0.0.1:${port}/`, { t: "send", sessionId: "voice", speak: true, text: "!echo invasao" });
    assert.equal(injecao.t, "unauth", `injeção na sessão de voz não pode ser aceita sem login: ${JSON.stringify(injecao)}`);

    // O listener desta máquina lê o segredo do disco (só um processo local consegue) e segue vivo.
    const token = readFileSync(join(home, ".jarvis", "wake-token"), "utf8").trim();
    assert.ok(token.length >= 32, "o Hub grava um segredo de alta entropia por boot");
    const localSocket = await openSocket(`ws://127.0.0.1:${port}/`);
    try {
      const waitingStatePromise = nextFrame(localSocket, (m) => m.t === "wake_state" && m.listener?.online === 1 && m.listener?.active === 0 && m.listener?.connected === 0, 10_000, "local waiting wake_state");
      localSocket.send(JSON.stringify({ t: "wake_hello", wakeToken: token }));
      const registered = await nextFrame(localSocket, (m) => m.t === "voice_ownership_state" && Array.isArray(m.devices) && m.devices.some((d: any) => d.authorized === false), 10_000, "local ownership registration");
      const waitingState = await waitingStatePromise;
      assert.equal(waitingState.listener.online, 1, "o listener autenticado aparece online antes de obter a lease");
      assert.equal(waitingState.listener.active, 0, "aguardar a lease não é captura ativa");
      const localDevice = registered.devices.find((d: any) => d.authorized === false && typeof d.deviceId === "string");
      assert.ok(localDevice?.deviceId, "o listener local precisa ser publicado antes da autorização");

      const allowResponse = await fetch(`http://127.0.0.1:${adminPort}/admin/voice`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: `/voice allow ${localDevice.deviceId}` }),
      });
      assert.equal(allowResponse.ok, true);
      const allowed = await allowResponse.json() as { ok?: boolean };
      assert.equal(allowed.ok, true, "a autorização explícita do listener local deve passar");

      const offerPromise = nextFrame(localSocket, (m) => m.t === "voice_lease_offer", 10_000, "local lease offer");
      const useResponse = await fetch(`http://127.0.0.1:${adminPort}/admin/voice`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: `/voice use ${localDevice.deviceId}` }),
      });
      assert.equal(useResponse.ok, true);
      const used = await useResponse.json() as { ok?: boolean };
      assert.equal(used.ok, true, "o listener local autorizado deve poder ser selecionado");

      const offer = await offerPromise;
      localSocket.send(JSON.stringify({ t: "voice_lease_ack", leaseId: offer.lease.leaseId, epoch: offer.lease.epoch, state: "active", wakeToken: token }));
      const comToken = await nextFrame(localSocket, (m) => m.t === "wake_state" && m.listener?.online === 1 && m.listener?.active === 1 && m.listener?.connected === 1 && m.ownership?.activeLease?.state === "active", 10_000, "local authenticated wake_state");
      assert.equal(comToken.t, "wake_state", `com o segredo local o wake continua funcionando, veio ${JSON.stringify(comToken)}`);
      assert.equal(comToken.listener.online, 1, "a presença autenticada do listener fica separada da lease");
      assert.equal(comToken.listener.active, 1, "a captura ativa é explicitamente reportada");
       } finally { await closeSocket(localSocket); await waitVoiceLeaseGone(adminPort); }

    // A computer that is not the Hub host uses a dedicated least-privilege token. It must complete
    // the token handshake before registering, and the same socket must never become a browser client.
    {
      const mintedResponse = await fetch(`http://127.0.0.1:${adminPort}/admin/voice-token`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Desktop remoto", deviceId: "desktop:remoto" }),
      });
      assert.equal(mintedResponse.ok, true);
      const minted = await mintedResponse.json() as { token: string; tokenId: string; deviceId: string };
      assert.ok(minted.token && minted.tokenId);
      const remote = await openSocket(`ws://127.0.0.1:${port}/`);
      try {
        remote.send(JSON.stringify({ t: "voice_auth", token: minted.token, deviceId: minted.deviceId, label: "Desktop remoto" }));
        const authed = await nextFrame(remote, (m) => m.t === "voice_auth_ok", 10_000, "voice_auth_ok");
        assert.equal(authed.deviceId, "desktop:remoto");
        remote.send(JSON.stringify({ t: "wake_hello", deviceId: "desktop:remoto", kind: "desktop", capabilities: { wake: true, capture: true } }));
        const remoteState = await nextFrame(remote, (m) => m.t === "voice_ownership_state", 10_000, "remote voice_ownership_state");
        assert.ok(Array.isArray(remoteState.devices));
        remote.send(JSON.stringify({ t: "conversation_list" }));
        const fenced = await nextFrame(remote, (m) => m.t === "voice_error", 10_000, "voice-only fence");
        assert.equal(fenced.errorCode, "voice_listener_frame_required");
      } finally { await closeSocket(remote); }

      const wrongDevice = await openSocket(`ws://127.0.0.1:${port}/`);
      try {
        wrongDevice.send(JSON.stringify({ t: "voice_auth", token: minted.token, deviceId: "desktop:outro" }));
        const rejected = await nextFrame(wrongDevice, (m) => m.t === "voice_auth_error", 10_000, "wrong-device rejection");
        assert.match(String(rejected.error || ""), /vinculado|inválido/);
      } finally { await closeSocket(wrongDevice); }
    }

    // O wake autenticado não pode escolher o Runner local por conta própria: sem uma seleção
    // publicada pelo Hub, a voz falha fechada em vez de cair silenciosamente no processo local.
    {
      const ws = await openSocket(`ws://127.0.0.1:${port}/`);
      try {
        ws.send(JSON.stringify({ t: "wake_hello", wakeToken: token }));
        const offer = await nextFrame(ws, (m) => m.t === "voice_lease_offer", 10_000, "local test lease offer");
        ws.send(JSON.stringify({ t: "voice_lease_ack", leaseId: offer.lease.leaseId, epoch: offer.lease.epoch, state: "active", wakeToken: token }));
        await nextFrame(ws, (m) => m.t === "wake_state" && m.listener?.online === 1 && m.listener?.active === 1 && m.listener?.connected === 1 && m.ownership?.activeLease?.state === "active", 10_000, "local active wake_state");
        ws.send(JSON.stringify({
          t: "voice",
          sessionId: "voice",
          speak: true,
          audio: "YQ==",
          vtid: "vtid-no-runner",
          flowId: "wf-no-runner",
          wakeToken: token,
        }));
        const rejected = await nextFrame(ws, (m) => m.t === "voice_failed", 10_000, "runner-not-selected voice_failed");
        assert.equal(rejected.errorCode, "runner_not_selected");
        assert.equal(rejected.flowId, "wf-no-runner");
      } finally { await closeSocket(ws); await waitVoiceLeaseGone(adminPort); }
    }

    // Uma segunda aba/processo de wake não pode assumir o microfone nem disputar a mesma lease.
    {
      const first = await openSocket(`ws://127.0.0.1:${port}/`);
      const second = await openSocket(`ws://127.0.0.1:${port}/`);
     try {
       first.send(JSON.stringify({ t: "wake_hello", wakeToken: token }));
       await nextFrame(first, (m) => m.t === "voice_cfg", 10_000, "duplicate first voice_cfg");
       second.send(JSON.stringify({ t: "wake_hello", wakeToken: token }));
       const rejected = await nextFrame(second, (m) => m.t === "voice_error", 10_000, "duplicate listener rejection");
       assert.equal(rejected.errorCode, "voice_transfer_in_progress");
      } finally {
        await closeSocket(first);
        await closeSocket(second);
        await waitVoiceLeaseGone(adminPort);
      }
    }

    // Microfone que abre mas entrega silêncio digital (2026-10-26: headset mudo, "Hey Jarvis" surdo por
    // 15 h com o listener dizendo "ok"). O listener agora reporta "silent", e o Hub tem que repassar esse
    // estado aos Ajustes — antes ele reduzia qualquer status desconhecido a "unknown".
    {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
      try {
        await new Promise<void>((res, rej) => { ws.once("open", () => res()); ws.once("error", rej); });
        const states: any[] = [];
        ws.on("message", (raw) => { try { const m = JSON.parse(raw.toString()); if (m.t === "wake_state") states.push(m); } catch { /* ignore */ } });
        const until = async (pred: (m: any) => boolean) => {
          const end = Date.now() + 10_000;
          while (Date.now() < end) { const hit = states.find(pred); if (hit) return hit; await new Promise((r) => setTimeout(r, 50)); }
          throw new Error("wake_state esperado não chegou: " + JSON.stringify(states.slice(-3)));
        };
        ws.send(JSON.stringify({ t: "wake_hello", wakeToken: token }));
        await until(() => true);
        ws.send(JSON.stringify({ t: "wake_status", mic: "silent", error: "sem som ha 10 s: mudo?", device: "Microfone (G933)", wakeToken: token }));
        const silent = await until((m) => m.listener?.mic === "silent");
        assert.equal(silent.listener.micError, "sem som ha 10 s: mudo?", "o motivo chega aos Ajustes");
        assert.equal(silent.listener.device, "Microfone (G933)");
        ws.send(JSON.stringify({ t: "wake_status", mic: "ok", device: "Microfone (Webcam)", wakeToken: token }));
        await until((m) => m.listener?.mic === "ok" && m.listener?.device === "Microfone (Webcam)");
       } finally { await closeSocket(ws); await waitVoiceLeaseGone(adminPort); }
    }

    // Um segredo ERRADO do mesmo tamanho não passa (a comparação é por valor, não por formato).
    const errado = await askOnce(`ws://127.0.0.1:${port}/`, { t: "wake_hello", wakeToken: "f".repeat(token.length) });
    assert.equal(errado.t, "unauth");
  } finally {
    await stop(hubPid);
    try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});
