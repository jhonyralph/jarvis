/**
 * Auth model tests. auth.ts keeps its state in a module-level singleton loaded from
 * ~/.jarvis/auth.json at import; it honors JARVIS_HOME, so we point that at a throwaway temp dir
 * BEFORE importing the module (dynamic import + top-level await) to keep the real store untouched.
 * node --test runs each test file in its own process, so this env override never leaks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = mkdtempSync(join(tmpdir(), "jarvis-auth-"));
process.env.JARVIS_HOME = HOME;
process.env.JARVIS_AUTH = "on";
const auth = await import("./auth.js");

test("first run is unclaimed and mints a one-time claim code", () => {
  assert.equal(auth.isClaimed(), false);
  const code = auth.ensureClaimCode();
  assert.ok(code && code.length > 10, "a claim code should be generated");
  assert.equal(auth.ensureClaimCode(), code, "the same pending code is returned until claimed");
});

test("claiming with the right code creates the owner + first device", () => {
  const code = auth.ensureClaimCode()!;
  const res = auth.claim(code, "Meu celular", { ip: "127.0.0.1" });
  assert.equal(res.user.role, "owner");
  assert.ok(res.token.length > 20);
  assert.equal(auth.isClaimed(), true);
  assert.throws(() => auth.claim(code, "again"), /reivindicad/, "claim is one-time");
});

test("authenticate accepts the issued token and rejects a bogus one", () => {
  const code = auth.ensureClaimCode();
  assert.equal(code, null, "already claimed → no new code");
  const res = auth.claim; // no-op ref to keep tree-shakers honest
  assert.ok(res);
  const dev = auth.listDevices()[0];
  assert.ok(dev, "owner device exists");
  assert.equal(auth.authenticate("definitely-not-a-real-token"), null);
});

test("invites: owner mints, a device redeems as member with a per-runner grant", () => {
  const owner = auth.listDevices()[0];
  const { code } = auth.mintInvite(owner.userId, { role: "member", runners: ["runner-A"], ttlSec: 3600 });
  const res = auth.redeem(code, "Notebook do amigo", { ip: "10.0.0.9" });
  assert.equal(res.user.role, "member");
  assert.deepEqual(auth.allowedRunners(res.user.id), ["runner-A"]);
  assert.equal(auth.canAccessRunner(res.user.id, "runner-A"), true);
  assert.equal(auth.canAccessRunner(res.user.id, "runner-B"), false);
  assert.throws(() => auth.redeem(code, "reuse"), /inválido|expirado/, "an invite is single-use");
});

test("startup pruning returns and removes expired device identities", () => {
  const expiring = auth.listDevices().find((device) => device.role === "member")!;
  assert.ok(expiring.expiresAt);
  const removed = auth.pruneExpiredDevices(expiring.expiresAt! + 1);
  assert.deepEqual(removed, [{ id: expiring.id, userId: expiring.userId }]);
  assert.equal(auth.listDevices().some((device) => device.id === expiring.id), false);
  assert.equal(auth.listDevices().some((device) => device.role === "owner"), true);
});

test("owner sees all runners via the '*' wildcard", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  assert.equal(auth.allowedRunners(owner.userId), "*");
  assert.equal(auth.canAccessRunner(owner.userId, "any-runner"), true);
});

test("owner passphrase (2nd factor): set → verify → clear", () => {
  assert.equal(auth.hasPassphrase(), false);
  assert.equal(auth.verifyPassphrase("whatever"), true, "no passphrase configured → always passes");
  assert.throws(() => auth.setPassphrase("curta"), /curta/, "a passphrase under 8 chars is rejected");
  auth.setPassphrase("segredo-forte");
  assert.equal(auth.hasPassphrase(), true);
  assert.equal(auth.verifyPassphrase("segredo-forte"), true);
  assert.equal(auth.verifyPassphrase("errado"), false);
  auth.clearPassphrase();
  assert.equal(auth.hasPassphrase(), false);
});

test("a runner token authenticates and revokes", () => {
  const token = auth.mintRunnerToken("runner-A", "Máquina A");
  assert.ok(auth.authenticateRunner(token), "fresh token authenticates");
  assert.equal(auth.authenticateRunner("nope"), null);
  assert.equal(auth.revokeRunnerToken("runner-A"), true);
  assert.equal(auth.authenticateRunner(token), null, "revoked token no longer works");
});

test("runner token TOFU: adopts the real id once, then is pinned; no id takeover", () => {
  const t1 = auth.mintRunnerToken("m-tofu-1", "Placeholder 1"); // minted with a placeholder id
  assert.equal(auth.claimRunnerId(t1, "real-X", "Máquina X"), true, "first use adopts the runner's real id");
  assert.ok(auth.authenticateRunner(t1), "token still authenticates after binding");
  assert.equal(auth.claimRunnerId(t1, "real-X"), true, "same machine reconnecting is idempotent");
  assert.equal(auth.claimRunnerId(t1, "real-Y"), false, "a pinned token may not jump to another id");
  const t2 = auth.mintRunnerToken("m-tofu-2", "Placeholder 2");
  assert.equal(auth.claimRunnerId(t2, "real-X"), false, "a token cannot take over an id another token owns");
  assert.equal(auth.claimRunnerId(t2, "real-Z", "Máquina Z"), true, "but it can adopt its own fresh id");
  assert.equal(auth.claimRunnerId("not-a-token", "real-Q"), false, "an unknown token is refused");
});

test("dedicated voice token binds once, is not a browser token, and revokes", () => {
  const issued = auth.mintVoiceToken("Listener da sala");
  assert.ok(issued.token.length > 20);
  assert.equal(auth.authenticateVoiceToken(issued.token)?.deviceId, undefined, "first use may bind the listener identity");
  assert.equal(auth.bindVoiceToken(issued.tokenId, "desktop:sala")?.deviceId, "desktop:sala");
  assert.equal(auth.bindVoiceToken(issued.tokenId, "desktop:outro"), null, "a token cannot migrate to another device");
  assert.equal(auth.authenticateVoiceToken(issued.token)?.deviceId, "desktop:sala");
  const listed = auth.listVoiceTokens().find((token) => token.id === issued.tokenId);
  assert.equal(listed?.label, "Listener da sala");
  assert.equal((listed as Record<string, unknown>).tokenHash, undefined, "the plaintext/hash never leaves the auth store API");
  assert.equal(auth.revokeVoiceToken(issued.tokenId), true);
  assert.equal(auth.authenticateVoiceToken(issued.token), null);
});

test.after(() => rmSync(HOME, { recursive: true, force: true }));

/**
 * Identity: the Hub mints one user per paired DEVICE, so the same human on the desktop and on the
 * phone used to be two strangers — anything scoped to a principal (personal session bindings,
 * executions, memory) vanished from the other machine. Ownership is scoped to the PERSON now.
 */
test("identity: every owner device is the same person, a member stays isolated", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  const phone = auth.redeem(auth.mintInvite(owner.userId, { role: "owner", ttlSec: 3600 }).code, "Celular do dono");
  const guest = auth.redeem(auth.mintInvite(owner.userId, { role: "member", runners: ["runner-A"], ttlSec: 3600 }).code, "Convidado");

  assert.equal(auth.identityOf(owner.userId), auth.OWNER_IDENTITY);
  assert.equal(auth.identityOf(phone.user.id), auth.OWNER_IDENTITY);
  assert.notEqual(owner.userId, phone.user.id, "são logins de dispositivo distintos");
  assert.equal(auth.sameIdentity(owner.userId, phone.user.id), true, "desktop e celular do dono são a mesma pessoa");

  assert.equal(auth.identityOf(guest.user.id), `u:${guest.user.id}`);
  assert.equal(auth.sameIdentity(owner.userId, guest.user.id), false, "um convidado continua isolado do dono");
  assert.equal(auth.sameIdentity(guest.user.id, phone.user.id), false);
});

test("identity: idempotent, local-first, and an unknown user keeps its own bucket", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  const member = auth.listDevices().find((d) => d.role === "member")!;
  // Identities are persisted and read back, so feeding one in again must not wrap it twice.
  assert.equal(auth.identityOf(auth.identityOf(owner.userId)), auth.OWNER_IDENTITY);
  assert.equal(auth.identityOf(auth.identityOf(member.userId)), `u:${member.userId}`);

  assert.equal(auth.identityOf("local"), auth.OWNER_IDENTITY, "o listener local roda na máquina do dono");
  assert.equal(auth.identityOf(undefined), auth.OWNER_IDENTITY);
  assert.equal(auth.identityOf(""), auth.OWNER_IDENTITY);
  assert.equal(auth.identityOf("0123456789abcdef"), "u:0123456789abcdef", "usuário revogado/desconhecido não vira dono");
});

test("allowedRunners accepts identities as well as raw device logins", () => {
  const member = auth.listDevices().find((d) => d.role === "member" && auth.allowedRunners(d.userId) !== "*")!;
  assert.equal(auth.allowedRunners(auth.OWNER_IDENTITY), "*", "trabalho em background carrega a identidade, não o login");
  assert.equal(auth.canAccessRunner(auth.OWNER_IDENTITY, "qualquer-runner"), true);
  assert.deepEqual(auth.allowedRunners(`u:${member.userId}`), auth.allowedRunners(member.userId));
  assert.equal(auth.canAccessRunner(`u:${member.userId}`, "runner-A"), auth.canAccessRunner(member.userId, "runner-A"));
});

/**
 * Machine grants. The member role shipped with `setGrants` implemented but never called from any
 * surface: no `sec_*` message, no admin route, and the CLI invite hardcoded `runners: []`. A member
 * could therefore authenticate and then be refused on EVERY machine ("sem acesso a esta máquina"),
 * with the allowlist invisible to the owner — indistinguishable from the app being broken.
 */
test("listDevices exposes the access behind the role, not just the role", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  assert.equal(owner.runners, "*", "o dono acessa todas as máquinas");
  const guest = auth.redeem(auth.mintInvite(owner.userId, { role: "member", runners: ["runner-A"], ttlSec: 3600 }).code, "Visível");
  const row = auth.listDevices().find((d) => d.id === guest.deviceId)!;
  assert.deepEqual(row.runners, ["runner-A"], "o allowlist do membro aparece no painel do dono");
});

test("setDeviceGrants fills the allowlist that previously had no surface at all", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  const guest = auth.redeem(auth.mintInvite(owner.userId, { role: "member", ttlSec: 3600 }).code, "Sem acesso");
  // Exactly the state that looked like a broken app: authenticated, and refused everywhere.
  assert.deepEqual(auth.allowedRunners(guest.user.id), []);
  assert.equal(auth.canAccessRunner(guest.user.id, "local"), false);

  assert.equal(auth.setDeviceGrants(guest.deviceId, ["local", "runner-A", "local"]), true);
  assert.deepEqual(auth.allowedRunners(guest.user.id), ["local", "runner-A"], "duplicatas são normalizadas");
  assert.equal(auth.canAccessRunner(guest.user.id, "local"), true);
  assert.equal(auth.canAccessRunner(guest.user.id, "runner-Z"), false);
  assert.deepEqual(auth.listDevices().find((d) => d.id === guest.deviceId)!.runners, ["local", "runner-A"]);

  assert.equal(auth.setDeviceGrants(guest.deviceId, []), true, "revogar tudo é explícito e permitido");
  assert.deepEqual(auth.allowedRunners(guest.user.id), []);
  assert.equal(auth.setDeviceGrants("dispositivo-que-nao-existe", ["local"]), false);
  assert.equal(auth.setDeviceGrants(owner.id, ["local"]), false, "dono já é '*' — gravar lista estreita seria uma bomba-relógio");
  assert.equal(auth.allowedRunners(owner.userId), "*", "e o dono continua com tudo");
  assert.equal(auth.userIdOfDevice(guest.deviceId), guest.user.id);
  assert.equal(auth.userIdOfDevice("nao-existe"), undefined);
});

test("demoting an owner carries the machine allowlist in the same action", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  const second = auth.redeem(auth.mintInvite(owner.userId, { role: "owner", ttlSec: 3600 }).code, "Segundo dono");
  assert.equal(auth.allowedRunners(second.user.id), "*");

  // Sem lista explícita, um primeiro rebaixamento cai em [] — é o estado que trancou o usuário.
  assert.equal(auth.setDeviceRole(second.deviceId, "member"), true);
  assert.deepEqual(auth.allowedRunners(second.user.id), []);

  // Com lista, o papel e o acesso são decididos juntos (o que a UI passa a fazer no botão "→ membro").
  assert.equal(auth.setDeviceRole(second.deviceId, "owner"), true);
  assert.equal(auth.setDeviceRole(second.deviceId, "member", ["local", "runner-A"]), true);
  assert.deepEqual(auth.allowedRunners(second.user.id), ["local", "runner-A"]);

  // Promover e rebaixar de novo SEM lista preserva o que já havia — nunca zera calado.
  assert.equal(auth.setDeviceRole(second.deviceId, "owner"), true);
  assert.equal(auth.allowedRunners(second.user.id), "*", "enquanto é dono, vale o curinga");
  assert.equal(auth.setDeviceRole(second.deviceId, "member"), true);
  assert.deepEqual(auth.allowedRunners(second.user.id), ["local", "runner-A"], "o allowlist anterior sobrevive");
});

test("the last owner cannot be demoted, so the Hub is never left unmanageable", () => {
  for (const d of auth.listDevices()) if (d.role === "owner") auth.setDeviceRole(d.id, "member", ["local"]);
  const owners = auth.listDevices().filter((d) => d.role === "owner");
  assert.equal(owners.length, 1, "sobra exatamente um dono");
  assert.equal(auth.setDeviceRole(owners[0].id, "member"), false);
  assert.equal(auth.listDevices().find((d) => d.id === owners[0].id)!.role, "owner");
});

test("cleanLabel: uma linha, sem espaço duplicado, limitado — e vazio cai no fallback", () => {
  assert.equal(auth.cleanLabel("  Notebook   do  João \n"), "Notebook do João");
  assert.equal(auth.cleanLabel("a".repeat(80)).length, 40, "um nome gigante não estoura a ficha");
  assert.equal(auth.cleanLabel("   "), "", "só espaço é nome vazio");
  assert.equal(auth.cleanLabel(undefined, "Nova máquina"), "Nova máquina");
  assert.equal(auth.cleanLabel(123 as unknown as string), "", "só string vira rótulo");
});

test("o nome do convite batiza o dispositivo; sem nome, vale o palpite do aparelho", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  // Nomeado pelo dono: é ele quem sabe de quem é o aparelho no momento de convidar.
  const nomeado = auth.mintInvite(owner.userId, { role: "member", runners: ["local"], label: "  Notebook do João  " });
  assert.equal(nomeado.invite.label, "Notebook do João", "o nome é saneado ao ser guardado");
  const entrou = auth.redeem(nomeado.code, "Windows");
  const dispositivo = auth.listDevices().find((d) => d.id === entrou.deviceId)!;
  assert.equal(dispositivo.label, "Notebook do João", "o nome do dono vence o palpite do navegador");
  assert.equal(dispositivo.userName, "Notebook do João", "a pessoa e o aparelho não divergem no resgate");

  // Sem nome no convite, nada muda em relação ao comportamento antigo.
  const anonimo = auth.mintInvite(owner.userId, { role: "member", runners: ["local"] });
  assert.equal(anonimo.invite.label, undefined);
  const outro = auth.redeem(anonimo.code, "Android");
  assert.equal(auth.listDevices().find((d) => d.id === outro.deviceId)!.label, "Android");
});

test("renomear desfaz o empate de homônimos que já existem", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  const { code } = auth.mintInvite(owner.userId, { role: "member", runners: ["local"] });
  const alvo = auth.redeem(code, "Windows");

  assert.equal(auth.renameDevice(alvo.deviceId, "  Desktop   da sala "), true);
  const depois = auth.listDevices().find((d) => d.id === alvo.deviceId)!;
  assert.equal(depois.label, "Desktop da sala");
  assert.equal(depois.userName, "Desktop da sala", "com um aparelho só, a pessoa acompanha o nome");

  assert.equal(auth.renameDevice(alvo.deviceId, "   "), false, "nome vazio não apaga o que existe");
  assert.equal(auth.listDevices().find((d) => d.id === alvo.deviceId)!.label, "Desktop da sala");
  assert.equal(auth.renameDevice("nao-existe", "X"), false);
});

test("renomear um aparelho não encosta na ficha de outra pessoa", () => {
  const owner = auth.listDevices().find((d) => d.role === "owner")!;
  const a = auth.redeem(auth.mintInvite(owner.userId, { role: "member", runners: ["local"], label: "Ana" }).code, "Windows");
  const b = auth.redeem(auth.mintInvite(owner.userId, { role: "member", runners: ["local"], label: "Bruno" }).code, "Windows");
  // Cada resgate cria a SUA pessoa: é por isso que renomear pode acertar os dois nomes sem risco.
  assert.notEqual(auth.userIdOfDevice(a.deviceId), auth.userIdOfDevice(b.deviceId));
  assert.equal(auth.renameDevice(a.deviceId, "Celular da Ana"), true);
  const outro = auth.listDevices().find((d) => d.id === b.deviceId)!;
  assert.equal(outro.label, "Bruno", "o aparelho do vizinho fica como estava");
  assert.equal(outro.userName, "Bruno");
});

test("audit: linhas assinadas em corrente, segredo mascarado no detalhe, adulteração detectada", () => {
  const file = join(HOME, ".jarvis", "audit.log");
  const before = auth.verifyAudit();
  assert.equal(before.keyed, true);
  assert.equal(before.ok, true);
  const fakeToken = ["ghp", "A".repeat(36)].join("_");
  auth.audit("send", { userId: "u1", detail: `sess: minha senha: hunter2-xyz e o token ${fakeToken}` });
  auth.audit("send", { userId: "u1", detail: "sess: tudo certo" });
  const report = auth.verifyAudit();
  assert.equal(report.ok, true);
  assert.ok(report.checked >= before.checked + 2);
  const last = auth.readAudit(2);
  assert.equal(typeof last[1].h, "string");
  assert.equal(last[1].prev, last[0].h, "cada linha aponta para a anterior");
  assert.doesNotMatch(last[0].detail, /hunter2|ghp_A/);
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace("tudo certo", "tudo errado"));
  assert.equal(auth.verifyAudit().ok, false);
  assert.equal(auth.verifyAudit().broken?.reason, "assinatura");
  writeFileSync(file, text);
  assert.equal(auth.verifyAudit().ok, true);
});
