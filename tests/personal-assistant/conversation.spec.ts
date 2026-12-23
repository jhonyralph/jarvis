import { test, expect } from "@playwright/test";
import { installPersonalAssistantFixture, type FixtureAudit } from "./fixture";
import { buildConversationInbox } from "../../apps/hub/src/conversationInbox";
import type { ConversationTask } from "../../apps/hub/src/conversation";
let audit: FixtureAudit;
test.beforeEach(async ({ page }) => { audit = await installPersonalAssistantFixture(page, { conversation: true }); await page.clock.install(); await page.goto("/"); });
test.afterEach(() => { expect(audit.pageErrors).toEqual([]); expect(audit.externalRequests).toEqual([]); });

async function openVoiceSettings(page: import("@playwright/test").Page) {
  if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
  await page.locator("#settingsBtn").click();
  await expect(page.locator("#settings")).toBeVisible();
  const compactSection = page.locator("#setSection");
  if (await compactSection.isVisible()) await compactSection.selectOption("voz");
  else await page.locator('.snav[data-goto="voz"]').click();
  await expect(page.locator('.spanel[data-panel="voz"]')).toBeVisible();
}

test("conversation restores history, selects a task and separates stop/cancel/end", async ({ page }, testInfo) => {
  await page.getByRole("button", { name: "Conversa com a IA", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Conversar com Jarvis e acompanhar tarefas" });
  await expect(panel.getByText("Jarvis: Conversa anterior recuperada.")).toBeVisible();
  await expect(panel.getByText("Pedido antes da queda", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Selecionar", exact: true }).first().click();
  await expect(panel.getByText(/Tarefa em foco: Backend/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('conversation.png'), fullPage: true });
  await panel.getByLabel("Mensagem para o Jarvis").fill("status");
  await panel.getByRole("button", { name: "Conversar", exact: true }).click();
  await expect(panel.getByText(/Jarvis: Resposta curta/)).toBeVisible();
  await panel.getByRole("button", { name: "Parar áudio", exact: true }).click();
  await panel.getByText('Correção e encerramento',{exact:true}).click();
  await panel.getByRole("button", { name: "Cancelar tarefa selecionada", exact: true }).click();
  await panel.getByRole("button", { name: "Encerrar conversa", exact: true }).click();
  const sent = await page.evaluate(() => (window as any).__jarvisTest.sent.filter((f: any) => f.t === 'conversation_request').map((f: any) => f.text));
  expect(sent).toEqual(['status','Pare de falar','Cancele esta tarefa','Encerre a conversa']);
});

test("summary stays in the conversation flow instead of becoming a long overlay", async ({ page }) => {
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: 'history',
    sessionId: 'summary-session',
    runnerId: 'local',
    session: { title: 'Resumo do projeto', cwd: 'C:\\workspace', agent: 'codex' },
    messages: [
      { role: 'user', text: 'Como está o andamento?' },
      { role: 'assistant', text: 'Há duas frentes em andamento.' },
    ],
  }));
  await expect(page.locator('#log .msg.me')).toContainText('Como está o andamento?');
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: 'summary',
    sessionId: 'summary-session',
    runnerId: 'local',
    text: 'Duas frentes seguem em andamento; a próxima decisão é revisar o prazo.',
  }));
  await expect(page.locator('#log .summary-result')).toContainText('Resumo da conversa');
  await expect(page.locator('#log .summary-result')).toContainText('Duas frentes seguem em andamento');
  await expect(page.locator('body > .toast')).toHaveCount(0);
  await expect(page.locator('#log .msg.me')).toContainText('Como está o andamento?');
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: 'summary',
    sessionId: '__digest__',
    text: 'Há uma atividade em andamento e nenhuma decisão pendente.',
  }));
  await expect(page.locator('#log .summary-result')).toHaveCount(2);
  await expect(page.locator('#log .summary-result').last()).toContainText('Panorama entre sessões');
  await expect(page.locator('#log .summary-result').last()).toContainText('Ver sessões');
});

test("decision has an explicit source and diagnostics exposes devices ahead of advanced settings", async ({ page }) => {
  await page.getByRole("button", { name: "Conversa com a IA", exact: true }).click();
  await page.getByRole("button", { name: "Guardar decisão / responsabilidade", exact: true }).first().click();
  const memory=page.getByRole('dialog',{name:'Guardar informação com origem'});
  await memory.getByLabel('Tipo de informação').selectOption('responsibility');
  await memory.getByLabel('Decisão ou responsabilidade').fill('Jonathan revisa a API.');
  await memory.getByRole('button',{name:'Guardar',exact:true}).click();
  await expect(page.getByText('Guardado com a tarefa de origem.',{exact:true})).toBeVisible();
  const saved=await page.evaluate(()=>(window as any).__jarvisTest.sent.find((f:any)=>f.t==='conversation_memory'));
  expect(saved).toMatchObject({taskId:'task-live',kind:'responsibility',value:'Jonathan revisa a API.'});
  await page.getByRole('button',{name:'Fechar',exact:true}).click();
  await openVoiceSettings(page);
  await expect(page.getByRole('heading',{name:'Teste sua voz',exact:true})).toBeVisible();
  await expect(page.getByLabel('Microfone deste aparelho',{exact:true})).toBeVisible();
  await expect(page.getByText('Avançado · modelos, fim de fala e armazenamento',{exact:true})).toBeVisible();
});

test("PC listener device picker selects the headset and sends one canonical choice", async ({ page }) => {
  await openVoiceSettings(page);
  await page.evaluate(()=>(window as any).__jarvisTest.emit({t:'voice_cfg',cfg:{agent:'codex',devices:{input:'',output:''}}}));
  await page.evaluate(()=>(window as any).__jarvisTest.emit({t:'wake_state',listener:{connected:1,devices:[
    {id:'11',name:'Microfone (4- Logitech G933 Gaming Headset)',input:true,output:false},
    {id:'12',name:'Microfone (4- Logitech G933 Gaming Headset)',input:true,output:false},
    {id:'23',name:'Alto-falantes (4- Logitech G933 Gaming Headset)',input:false,output:true},
    {id:'24',name:'Alto-falantes (THX Spatial)',input:false,output:true},
  ],delivery:{pending:0,failed:0}}}));
  const listener=page.locator('details.voice-listener');
  await listener.locator('summary').click();
  const input=listener.getByLabel('Microfone do listener',{exact:true});
  const output=listener.getByLabel('Saída do listener',{exact:true});
  await expect(input).toBeEnabled();
  await expect(output).toBeEnabled();
  await expect(input.locator('option')).toHaveCount(2);
  await expect(output.locator('option')).toHaveCount(3);
  await output.selectOption({label:'Alto-falantes (4- Logitech G933 Gaming Headset)'});
  await listener.getByRole('button',{name:'Aplicar seleção',exact:true}).click();
  await expect.poll(async()=>(await page.evaluate(()=>(window as any).__jarvisTest.sent.find((f:any)=>f.t==='set_wake_devices')))).toMatchObject({
    input:'',
    output:'23',
  });
  const request=await page.evaluate(()=>(window as any).__jarvisTest.sent.find((f:any)=>f.t==='set_wake_devices'));
  await page.evaluate(()=>(window as any).__jarvisTest.emit({t:'voice_cfg',cfg:{agent:'codex',devices:{input:'',output:''}}}));
  await expect(output).toHaveValue('23');
  await page.evaluate((requestId)=>(window as any).__jarvisTest.emit({t:'wake_devices_result',requestId,ok:true,devices:{input:'',output:'23'}}),request.requestId);
  await expect(listener.getByText('Seleção salva no listener.',{exact:true})).toBeVisible();
  await page.evaluate(()=>(window as any).__jarvisTest.emit({t:'voice_cfg',cfg:{agent:'codex',devices:{input:'',output:''}}}));
  await expect(output).toHaveValue('23');
});

test("listener ownership keeps one authorized listener separate from the execution Runner", async ({ page }) => {
  await openVoiceSettings(page);
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: 'wake_state',
    enabled: true,
    ownership: {
      schemaVersion: 1,
      epoch: 4,
      desiredDeviceId: 'desktop:a',
      activeLease: { leaseId: 'lease-a', deviceId: 'desktop:a', epoch: 4, state: 'active', issuedAt: 1, expiresAt: 999999, lastRenewedAt: 2 },
      authorizedDeviceIds: ['desktop:a'],
      failoverEnabled: true,
      failoverOrder: ['desktop:a', 'desktop:b'],
      updatedAt: 2,
    },
    ownershipDevices: [
      { deviceId: 'desktop:a', label: 'Computador principal', kind: 'desktop', authorized: true, lifecycle: 'active', capabilities: { wake: true, capture: true, foregroundOnly: false, realtimeClient: true }, updatedAt: 2 },
      { deviceId: 'desktop:b', label: 'Notebook reserva', kind: 'desktop', authorized: false, lifecycle: 'available', capabilities: { wake: true, capture: true, foregroundOnly: false, realtimeClient: true }, updatedAt: 2 },
    ],
    listener: { connected: 1, devices: [], delivery: { pending: 0, failed: 0 } },
  }));
  const listener = page.locator('details.voice-listener');
  await listener.locator('summary').click();
  await expect(listener.getByText('Este listener é independente do Runner que executa as tarefas.', { exact: false })).toBeVisible();
  const select = listener.getByLabel('Listener de escuta', { exact: true });
  await expect(select).toHaveValue('desktop:a');
  await select.selectOption('desktop:b');
  await listener.getByRole('button', { name: 'Autorizar dispositivo', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => (window as any).__jarvisTest.sent.find((f: any) => f.t === 'voice_ownership_command')?.command)).toBe('/voice allow desktop:b');
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: 'voice_control_result', ok: true, text: 'Dispositivo autorizado.',
    state: { schemaVersion: 1, epoch: 4, desiredDeviceId: 'desktop:a', activeLease: { leaseId: 'lease-a', deviceId: 'desktop:a', epoch: 4, state: 'active', issuedAt: 1, expiresAt: 999999, lastRenewedAt: 2 }, authorizedDeviceIds: ['desktop:a', 'desktop:b'], failoverEnabled: true, failoverOrder: ['desktop:a', 'desktop:b'], updatedAt: 3 },
    devices: [
      { deviceId: 'desktop:a', label: 'Computador principal', kind: 'desktop', authorized: true, lifecycle: 'active', capabilities: { wake: true, capture: true, foregroundOnly: false, realtimeClient: true }, updatedAt: 2 },
      { deviceId: 'desktop:b', label: 'Notebook reserva', kind: 'desktop', authorized: true, lifecycle: 'available', capabilities: { wake: true, capture: true, foregroundOnly: false, realtimeClient: true }, updatedAt: 3 },
    ],
  }));
  await select.selectOption('desktop:b');
  await listener.getByRole('button', { name: 'Usar este listener', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => (window as any).__jarvisTest.sent.filter((f: any) => f.t === 'voice_ownership_command').at(-1)?.command)).toBe('/voice use desktop:b');
});

test("listener ownership exposes the explicit failover order", async ({ page }) => {
  await openVoiceSettings(page);
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: 'wake_state',
    enabled: true,
    ownership: {
      schemaVersion: 1,
      epoch: 8,
      desiredDeviceId: 'desktop:a',
      activeLease: { leaseId: 'lease-a', deviceId: 'desktop:a', epoch: 8, state: 'active', issuedAt: 1, expiresAt: 999999, lastRenewedAt: 2 },
      authorizedDeviceIds: ['desktop:a', 'desktop:b'],
      failoverEnabled: true,
      failoverOrder: ['desktop:a', 'desktop:b'],
      updatedAt: 3,
    },
    ownershipDevices: [
      { deviceId: 'desktop:a', label: 'Computador principal', kind: 'desktop', authorized: true, lifecycle: 'active', capabilities: { wake: true, capture: true, foregroundOnly: false, realtimeClient: true }, updatedAt: 2 },
      { deviceId: 'desktop:b', label: 'Notebook reserva', kind: 'desktop', authorized: true, lifecycle: 'available', capabilities: { wake: true, capture: true, foregroundOnly: false, realtimeClient: true }, updatedAt: 3 },
    ],
    listener: { connected: 1, devices: [], delivery: { pending: 0, failed: 0 } },
  }));
  const listener = page.locator('details.voice-listener');
  await listener.locator('summary').click();
  await expect(listener.getByText('Ordem de failover', { exact: true })).toBeVisible();
  await expect(listener.getByText('1. Computador principal', { exact: true })).toBeVisible();
  await listener.locator('button[aria-label="Descer Computador principal"]').click();
  await expect.poll(async () => page.evaluate(() => (window as any).__jarvisTest.sent.filter((f: any) => f.t === 'voice_ownership_command').at(-1)?.command)).toBe('/voice priority desktop:a 2');
});

test("wake settings expose only the Portuguese Jarvis trigger without changing the continuous toggle", async ({ page }) => {
  if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
  await page.locator("#settingsBtn").click();
  await expect(page.locator("#settings")).toBeVisible();
  const compactSection = page.locator("#setSection");
  if (await compactSection.isVisible()) await compactSection.selectOption("voz");
  else await page.locator('.snav[data-goto="voz"]').click();
  const continuous = page.locator("#setWake");
  const continuousBefore = await continuous.isChecked();
  const trigger = page.locator("#wakeTriggerValue");
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveValue("Jarvis");
  await expect(trigger).toHaveAttribute("readonly", "");
  await expect(page.locator("#wakePhraseHint")).toContainText("Jarvis");
  const wakeModel = page.locator("#setWakeModel");
  await expect(wakeModel).toBeHidden();
  await expect(page.locator("#setWakeMode")).toBeHidden();
  await expect(page.locator("#setWakePhrase")).toBeHidden();
  await page.evaluate(() => (window as any).__jarvisTest.emit({ t: "voice_cfg", cfg: { agent: "codex", wakeModel: "hey_mycroft", wakeMode: "model", wakePhrase: "José" } }));
  await expect(trigger).toHaveValue("Jarvis");
  await expect(wakeModel).toHaveValue("jarvis");
  await expect(page.locator("#setWakeMode")).toHaveValue("custom_stt");
  await expect(page.locator("#setWakePhrase")).toHaveValue("Jarvis");
  await page.locator("#settingsSave").click();
  await expect(continuous).toBeChecked({ checked: continuousBefore });
  expect(await page.evaluate(() => (window as any).__jarvisTest.sent.some((f: any) => f.t === "wake" && f.enabled === false))).toBe(false);
});

test("wake settings reject arbitrary phrase edits and keep Jarvis canonical", async ({ page }) => {
  if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
  await page.locator("#settingsBtn").click();
  const compactSection = page.locator("#setSection");
  if (await compactSection.isVisible()) await compactSection.selectOption("voz");
  else await page.locator('.snav[data-goto="voz"]').click();
  const mode = page.locator("#setWakeMode");
  const phrase = page.locator("#setWakePhrase");
  await expect(mode).toBeHidden();
  await expect(phrase).toBeHidden();
  await expect(mode).toHaveValue("custom_stt");
  await expect(phrase).toHaveValue("Jarvis");
  await page.locator("#settingsSave").click();
  await page.evaluate(() => (window as any).__jarvisTest.emit({ t: "voice_cfg", cfg: { agent: "codex", wakeMode: "model", wakeModel: "hey_jarvis", wakePhrase: "" } }));
  await expect(mode).toHaveValue("custom_stt");
  await expect(phrase).toHaveValue("Jarvis");
  await expect(page.locator("#wakeTriggerValue")).toHaveValue("Jarvis");
});

test("Android wake settings request native permission and report the Android listener", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("jarvis", JSON.stringify({ mobileWakeMode: "disabled" }));
    const listeners: Record<string, (value: unknown) => void> = {};
    const state: any = { supported: true, running: false, permission: "not_granted", permissionGranted: false, mode: "foreground", engine: "test" };
    let permissionPrompted = false;
    const copy = () => ({ ...state });
    const wake = {
      isSupported: async () => copy(),
      status: async () => copy(),
      start: async (options: any) => { state.mode = options?.mode || "foreground"; if(!permissionPrompted){ permissionPrompted=true; listeners.status?.(copy()); return copy(); } state.running = true; state.error = ""; state.permission = "granted"; state.permissionGranted = true; listeners.status?.(copy()); return copy(); },
      stop: async () => { state.running = false; listeners.status?.(copy()); return copy(); },
      addListener: async (name: string, fn: (value: unknown) => void) => { listeners[name] = fn; return { remove: async () => { delete listeners[name]; } }; },
    };
    (window as any).__emitNativeWake = () => listeners.wake?.({ at: Date.now() });
    (window as any).__emitNativeWakeStatus = (next: any) => { Object.assign(state, next); listeners.status?.(copy()); };
    (window as any).__nativeWakeCalls = [];
    const originalStart = wake.start;
    wake.start = async (options: any) => { (window as any).__nativeWakeCalls.push(options); return originalStart(options); };
    (window as any).Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", Plugins: { JarvisWake: wake } };
  });
  await page.reload();
  if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
  await page.locator("#settingsBtn").click();
  const compactSection = page.locator("#setSection");
  if (await compactSection.isVisible()) await compactSection.selectOption("voz");
  else await page.locator('.snav[data-goto="voz"]').click();
  await expect(page.locator("#pcWakeRow")).toBeHidden();
  await expect(page.locator("#wakeStatus")).toBeHidden();
  await page.locator("#mobileWakeMode").selectOption("foreground");
  await expect.poll(async () => page.evaluate(() => (window as any).__jarvisTest.sent.some((f: any) => f.t === "wake_hello"))).toBe(true);
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: "voice_lease_offer",
    lease: { leaseId: "android-lease", deviceId: "android:test", epoch: 1, state: "active", issuedAt: 1, expiresAt: 999999, lastRenewedAt: 1 },
  }));
  await expect(page.locator("#mobileWakeStatus")).toContainText("permissão de microfone");
  await expect(page.locator("#mobileWakeGrant")).toBeVisible();
  await page.locator("#mobileWakeGrant").click();
  await expect(page.locator("#mobileWakeStatus")).toContainText("escuta ativa");
  await page.evaluate(() => (window as any).__emitNativeWakeStatus({ running: false, error: "Failed to initialize AudioRecord" }));
  await expect(page.locator("#mobileWakeStatus")).toContainText("escuta falhou");
  await expect.poll(async () => page.evaluate(() => (window as any).__jarvisTest.sent.some((f: any) => f.t === "voice_visibility" && f.leaseId === "android-lease" && f.visible === false))).toBe(true);
  await expect(page.locator("#mobileWakeMode option")).toHaveCount(2);
  await expect(page.locator("#mobileWakeMode option[value=background]")).toHaveCount(0);
  await page.locator("#mobileWakeMode").selectOption("disabled");
  await page.locator("#settingsSave").click();
  await expect(page.locator("#mobileWakeStatus")).toContainText("escuta desativada");
  await page.locator("#mobileWakeMode").selectOption("foreground");
  await page.locator("#settingsSave").click();
  await page.evaluate(() => (window as any).__jarvisTest.emit({
    t: "voice_lease_offer",
    lease: { leaseId: "android-lease-2", deviceId: "android:test", epoch: 2, state: "active", issuedAt: 2, expiresAt: 999999, lastRenewedAt: 2 },
  }));
  await expect.poll(async () => page.evaluate(() => (window as any).__nativeWakeCalls.at(-1)?.mode)).toBe("foreground");
  await expect(page.locator("#mobileWakeStatus")).toContainText("escuta ativa");
});

test("invalid playback reports error, never successful completion", async ({ page }) => {
  await expect(page.getByRole('button',{name:'Conversa com a IA',exact:true})).toBeVisible();
  await page.evaluate(()=>(window as any).__jarvisTest.emit({t:'tts',qid:'invalid-audio',audio:'%%%invalid',sessionId:'session-live',runnerId:'local'}));
  await expect.poll(async()=>page.evaluate(()=>(window as any).__jarvisTest.sent.find((f:any)=>f.t==='tts_played'&&f.qid==='invalid-audio')?.status)).toBe('error');
  expect(await page.evaluate(()=>(window as any).__jarvisTest.sent.some((f:any)=>f.t==='tts_started'&&f.qid==='invalid-audio'))).toBe(false);
});

test("main chat microphone requests GPT Live in the default conversation mode", async ({ page }) => {
  await expect(page.locator('#mic')).toHaveAttribute('aria-label','Falar agora');
  await expect(page.getByLabel('Uso do microfone')).toHaveValue('conversation');
  await page.evaluate(() => {
    class FixturePeerConnection {
      ontrack: ((event: unknown) => void) | null = null;
      onicecandidate: ((event: unknown) => void) | null = null;
      addTrack() {}
      createDataChannel() { return { readyState: 'open', close() {}, send() {} }; }
      async createOffer() { return { type: 'offer', sdp: 'fixture-offer-sdp' }; }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() {}
    }
    (window as any).RTCPeerConnection = FixturePeerConnection;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => ({ getTracks: () => [] }) });
  });
  await page.locator('#mic').click();
  await expect.poll(async()=>page.evaluate(()=>(window as any).__jarvisTest.sent.some((f:any)=>f.t==='gpt_live_open'))).toBe(true);
  expect(await page.evaluate(()=>(window as any).__jarvisTest.sent.some((f:any)=>f.t==='voice'))).toBe(false);
  await expect(page.locator('#mic')).toHaveAttribute('aria-label','Falar agora');
});

test("lost audio ACK retries the same captured request and stops after durable acknowledgement", async ({ page }) => {
  await expect(page.getByRole('button',{name:'Conversa com a IA',exact:true})).toBeVisible();
  // Ditado explícito continua usando o gravador local para transcrever no rascunho;
  // conversa e gatilho Jarvis usam o GPT Live por padrão.
  await page.getByLabel('Uso do microfone').selectOption('dictation');
  await expect(page.locator('#mic')).toHaveAttribute('aria-label','Falar agora');
  await page.locator('#mic').click();
  await expect(page.locator('#mic')).toHaveClass(/on/);
  await expect(page.locator('#mic')).toHaveAttribute('aria-label','Parar de ouvir');
  await expect(page.locator('#mic svg rect')).toHaveCount(1);
  await page.waitForTimeout(250); // fake browser microphone; no real ambient audio is recorded
  await page.locator('#mic').click();
  await expect(page.locator('#mic')).toHaveAttribute('aria-label','Falar agora');
  const sent = () => page.evaluate(()=>(window as any).__jarvisTest.sent.filter((f:any)=>f.t==='voice'));
  await expect.poll(async()=>(await sent()).length).toBe(1);
  const original=(await sent())[0];expect(original.dictation).toBe(true);expect(original.audio.length).toBeGreaterThan(0);
  await page.clock.runFor(21000);
  await expect.poll(async()=>(await sent()).length).toBeGreaterThan(1);
  expect((await sent()).every((f:any)=>f.vtid===original.vtid&&f.audio===original.audio)).toBe(true);
  await page.evaluate(id=>(window as any).__jarvisTest.emit({t:'voice_ack',vtid:id}),original.vtid);
  await page.clock.runFor(50);
  const count=(await sent()).length;
  await page.clock.runFor(21000);
  expect((await sent()).length).toBe(count);
});

test("5000 tasks and a 22-million-character legacy summary keep polling, DOM and typing bounded", async ({ page }, testInfo) => {
  const tasks: ConversationTask[] = Array.from({ length: 5000 }, (_, i) => ({ id: `scale-${i}`, runnerId: 'local', sessionId: `session-${i}`,
    title: `Escala ${i}`, state: 'succeeded', updatedAt: 5000-i, origin: 'Projeto', needsInput: false, canCancel: false,
    summary: i===0 ? 'x'.repeat(22_350_827) : 'Resultado preservado' }));
  let preferences: any = {quiet:false,seen:{}}, lastRequest: any = {}, maxBytes=0;
  await page.exposeFunction('__scaleInbox', (message: any) => {
    if(message.t==='conversation_list')lastRequest=message;
    if(message.taskId){const task=tasks.find(t=>t.id===message.taskId)!;preferences={...preferences,task:{runnerId:task.runnerId,sessionId:task.sessionId}};}
    const frame=buildConversationInbox(tasks,preferences,lastRequest,[]);
    maxBytes=Math.max(maxBytes,Buffer.byteLength(JSON.stringify(frame)));
    return frame;
  });
  await page.evaluate(()=>{(window as any).__jarvisTest.conversationResponder=(window as any).__scaleInbox;});
  await page.clock.runFor(10010);
  await expect.poll(()=>lastRequest.summaryOnly).toBe(true);
  await expect(page.locator('.conversation-task')).toHaveCount(0);
  await page.locator('#input').fill('Meu rascunho continua aqui');
  await page.clock.runFor(10010);
  await expect(page.locator('#input')).toHaveValue('Meu rascunho continua aqui');
  await page.getByRole('button',{name:'Conversa com a IA',exact:true}).click();
  const panel=page.getByRole('dialog',{name:'Conversar com Jarvis e acompanhar tarefas'});
  await expect(panel.locator('.conversation-task')).toHaveCount(50);
  await expect(panel.getByText('1–50 de 5000 tarefas',{exact:true})).toBeVisible();
  expect(await panel.locator('.conversation-task p').first().textContent()).toHaveLength(1200);
  await expect(panel.getByText(/Prévia do resultado/).first()).toBeVisible();
  await expect(panel.getByText(/Prévia do resultado/).nth(1)).toBeHidden();
  await panel.getByLabel('Mensagem para o Jarvis').fill('Texto sendo digitado');
  await page.evaluate(()=>{
    const state=window as any;state.__firstCard=document.querySelector('.conversation-task');state.__cardMutations=0;
    state.__cardObserver=new MutationObserver(records=>{state.__cardMutations+=records.length;});
    state.__cardObserver.observe(state.__firstCard.parentElement,{subtree:true,childList:true,characterData:true,attributes:true});
  });
  await page.clock.runFor(10010);
  await expect(panel.getByLabel('Mensagem para o Jarvis')).toBeFocused();
  await expect(panel.getByLabel('Mensagem para o Jarvis')).toHaveValue('Texto sendo digitado');
  expect(await page.evaluate(()=>(window as any).__firstCard===document.querySelector('.conversation-task'))).toBe(true);
  expect(await page.evaluate(()=>(window as any).__cardMutations)).toBe(0);
  await page.evaluate(()=>(window as any).__cardObserver.disconnect());
  // A changed card keeps its buttons/focus; an unchanged poll is not a full rebuild.
  await panel.getByRole('button',{name:'Selecionar',exact:true}).first().focus();
  tasks[0]={...tasks[0],state:'failed',updatedAt:6000};
  await page.clock.runFor(10010);
  await expect(panel.locator('.conversation-task').first()).toContainText('Falhou');
  await expect(panel.getByRole('button',{name:'Selecionar',exact:true}).first()).toBeFocused();
  expect(await page.evaluate(()=>(window as any).__firstCard===document.querySelector('.conversation-task'))).toBe(true);
  await panel.getByRole('button',{name:'Próxima página',exact:true}).click();
  await expect(panel.getByText('51–100 de 5000 tarefas',{exact:true})).toBeVisible();
  await expect(panel.locator('.conversation-task').first()).toContainText('Escala 50');
  await panel.getByRole('button',{name:'Selecionar',exact:true}).first().click();
  await expect(panel.getByText(/Tarefa em foco: Escala 50/)).toBeVisible();
  await panel.getByRole('button',{name:'Página anterior',exact:true}).click();
  await expect(panel.getByText('1–50 de 5000 tarefas',{exact:true})).toBeVisible();
  await expect(panel.getByText(/Tarefa em foco: Escala 50/)).toBeVisible();
  // Late replies from an older page must not overwrite the current page.
  await page.evaluate(()=>(window as any).__jarvisTest.emit({t:'conversation_inbox',requestId:'old-request',tasks:[],total:0,limit:50,offset:0}));
  await page.clock.runFor(10);
  await expect(panel.locator('.conversation-task')).toHaveCount(50);
  await panel.getByRole('button',{name:'Fechar',exact:true}).click();
  await expect(page.locator('.conversation-task')).toHaveCount(0);
  await page.clock.runFor(10010);
  await expect.poll(()=>lastRequest.summaryOnly).toBe(true);
  await expect(page.locator('#input')).toHaveValue('Meu rascunho continua aqui');
  await page.getByRole('button',{name:'Conversa com a IA',exact:true}).click();
  await expect(panel.locator('.conversation-task')).toHaveCount(50);
  await expect(panel.getByLabel('Mensagem para o Jarvis')).toHaveValue('Texto sendo digitado');
  await expect(panel.getByText(/Tarefa em foco: Escala 50/)).toBeVisible();
  await expect.poll(()=>lastRequest.summaryOnly).toBe(false);
  await page.screenshot({path:testInfo.outputPath('conversation-scale.png'),fullPage:true});
  expect(maxBytes).toBeLessThan(150_000);
  await testInfo.attach('bounded-payload.json',{body:JSON.stringify({tasks:5000,legacySummaryChars:22_350_827,maxResponseBytes:maxBytes,maxCards:50}),contentType:'application/json'});
});

test("legacy inboxes cannot build thousands of hidden cards or unbounded summary text", async ({ page }) => {
  await page.evaluate(()=>{
    const tasks=Array.from({length:5000},(_,i)=>({id:'old-'+i,runnerId:'local',sessionId:'s'+i,title:'Legado '+i,state:'failed',updatedAt:1,origin:'Projeto',summary:i===0?'x'.repeat(22_350_827):'ok'}));
    (window as any).__jarvisTest.emit({t:'conversation_inbox',tasks,preferences:{seen:{}},updates:[]});
  });
  await page.clock.runFor(10);
  await expect(page.locator('.conversation-task')).toHaveCount(0);
  // Hold the network response to inspect the legacy snapshot already in memory.
  await page.evaluate(()=>{(window as any).__jarvisTest.conversationResponder=()=>new Promise(()=>{});});
  await page.getByRole('button',{name:'Conversa com a IA',exact:true}).click();
  await expect(page.locator('.conversation-task')).toHaveCount(50);
  await expect(page.getByText('1–50 de 5000 tarefas',{exact:true})).toBeVisible();
  expect(await page.locator('.conversation-task p').first().textContent()).toHaveLength(1200);
  await page.getByRole('button',{name:'Próxima página',exact:true}).click();
  await expect(page.getByText('51–100 de 5000 tarefas',{exact:true})).toBeVisible();
});

test("conversation utility row keeps listener status and AI action compact", async ({ page }) => {
  const bar = page.locator(".conversation-bar");
  await expect(bar).toBeVisible();
  await expect(page.getByRole("button", { name: "Conversa com a IA", exact: true })).toHaveText("");
  await expect(page.getByRole("button", { name: "Iniciar conversa em tempo real", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Uso do microfone").locator("option[value=session]")).toHaveCount(0);
  await expect(page.locator(".conversation-listener-status")).toHaveAttribute("title", /Status pendente|Listener|Hub/);
  await page.evaluate(() => (window as any).__jarvisTest.emit({ t: "wake_state", enabled: true, listener: { online: 1, active: 0, mic: "ok" } }));
  await expect(page.locator(".conversation-listener-status")).toHaveAttribute("data-state", "waiting");
  await expect(page.locator(".conversation-listener-status")).toHaveAttribute("title", /Listener conectado.*aguardando captura.*mic ok/);
  const metrics = await bar.evaluate((element) => {
    const buttons = [...element.querySelectorAll("button")].map((button) => button.getBoundingClientRect().width);
    const rect = element.getBoundingClientRect();
    return { height: rect.height, maxButtonWidth: Math.max(...buttons), width: rect.width };
  });
  expect(metrics.height).toBeLessThanOrEqual(48);
  expect(metrics.maxButtonWidth).toBeLessThan(140);
  expect(metrics.width).toBeGreaterThan(0);
});

test("sidebar keeps history primary and puts commands in a separate vertical tab", async ({ page }) => {
  if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
  await expect(page.locator("#sideTabHistory")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#listTabs")).toBeVisible();
  await expect(page.locator("#sideHistoryPane")).toBeVisible();
  await expect(page.locator("#sideCommandsPane")).toBeHidden();
  await page.locator("#sideTabCommands").click();
  await expect(page.locator("#sideTabCommands")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#sideCommandsPane")).toBeVisible();
  await expect(page.locator("#sideHistoryPane")).toBeHidden();
  const commandRows = await page.locator("#quickRow .link").evaluateAll((buttons) => {
    const visible = buttons.filter((button) => getComputedStyle(button).display !== "none");
    const rects = visible.map((button) => button.getBoundingClientRect());
    return {
      count: visible.length,
      aligned: rects.length > 0 && rects.every((rect) => Math.abs(rect.x - rects[0].x) < 0.5 && Math.abs(rect.width - rects[0].width) < 0.5),
      labels: visible.every((button) => getComputedStyle(button.querySelector(".qtx") as HTMLElement).display !== "none"),
    };
  });
  expect(commandRows.count).toBeGreaterThan(0);
  expect(commandRows.aligned).toBe(true);
  expect(commandRows.labels).toBe(true);
  await page.locator("#sideTabHistory").click();
  await expect(page.locator("#sideHistoryPane")).toBeVisible();
  await expect(page.locator("#listTabs")).toBeVisible();
});

test("history pagination follows the scrolling history list", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("jarvis_recents_prefs", JSON.stringify({ groupBy: "none", sortBy: "recency", status: "active" })));
  await page.reload();
  await page.evaluate(() => {
    const now = Date.now();
    (window as any).__jarvisTest.emit({
      t: "sessions",
      runnerId: "local",
      sessions: Array.from({ length: 60 }, (_, index) => ({
        id: `scroll-session-${index}`,
        runnerId: "local",
        cwd: "C:\\workspace",
        title: `Sessão rolável ${index + 1}`,
        agent: "codex",
        updatedAt: now - index,
      })),
    });
  });

  await expect(page.locator("#recents .item")).toHaveCount(16);
  await page.locator("#recents").evaluate((element) => {
    const list = element as HTMLElement;
    list.scrollTop = list.scrollHeight;
    list.dispatchEvent(new Event("scroll"));
  });
  await expect.poll(() => page.locator("#recents .item").count()).toBeGreaterThan(16);
});
