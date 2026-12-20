import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DeviceLangStore, ServerTranslator } from "./i18nServer.js";

const REAL_CATALOG = fileURLToPath(new URL("../web/i18n-catalog.js", import.meta.url));

test("o catálogo de verdade carrega e traduz os títulos do push", () => {
  const t = new ServerTranslator(REAL_CATALOG);
  assert.equal(t.translate("Jarvis · falhou", "en"), "Jarvis · failed");
  assert.equal(t.translate("Jarvis · 3 eventos", "es"), "Jarvis · 3 eventos");
  assert.equal(t.translate("Jarvis · concluído", "pt"), "Jarvis · concluído", "português não muda");
  assert.equal(t.translate("Jarvis · concluído", undefined), "Jarvis · concluído", "aparelho sem idioma conhecido não muda");
});

test("push agrupado: traduz cada pedaço entre ' | ' e cada linha", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-i18n-"));
  try {
    const file = join(dir, "cat.js");
    writeFileSync(file, '/* { comentário } */\nwindow.JARVIS_I18N_CATALOG = {"Falha:":["Failure:","Fallo:"],"Sistema":["System","Sistema"]};\n');
    const t = new ServerTranslator(file);
    assert.equal(t.translate("Falha: build x | Sistema: máquina y", "en"), "Failure: build x | System: máquina y");
    assert.equal(t.translate("Sistema\nFalha: z", "es"), "Sistema\nFallo: z");
    // Catálogo editado sem reiniciar o Hub: recarrega pelo mtime.
    writeFileSync(file, 'window.JARVIS_I18N_CATALOG = {"Sistema":["Platform","Plataforma"]};\n');
    const later = new Date(Date.now() + 5_000);
    utimesSync(file, later, later);
    assert.equal(t.translate("Sistema", "en"), "Platform");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("catálogo ausente ou quebrado: texto sai como está", () => {
  const t = new ServerTranslator(join(tmpdir(), "nao-existe-jarvis-i18n.js"));
  assert.equal(t.translate("Jarvis · falhou", "en"), "Jarvis · falhou");
});

test("idioma por aparelho persiste e recusa valor inválido", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-langs-"));
  try {
    const a = new DeviceLangStore(dir);
    assert.equal(a.get("cel-1"), undefined);
    assert.equal(a.set("cel-1", "en"), true);
    assert.equal(a.set("cel-1", "en"), false, "sem mudança não regrava");
    assert.equal(a.set("cel-2", "fr"), false);
    assert.equal(a.set(undefined, "es"), true);
    const b = new DeviceLangStore(dir);
    assert.equal(b.get("cel-1"), "en");
    assert.equal(b.get("cel-2"), undefined);
    assert.equal(b.get(undefined), "es", "sem aparelho vira 'local'");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
