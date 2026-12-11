// Instala o markitdown (Microsoft) num venv PRÓPRIO do Jarvis: ~/.jarvis/venvs/markitdown.
//
// O Hub usa este venv para converter anexos PDF/DOCX/PPTX/XLSX/XLS/EPUB em Markdown antes de mandá-los
// às IAs (apps/hub/src/markitdown.ts). Sem o venv, os anexos seguem como antes — nada quebra.
//
// Por que um venv separado e não o Python da voz: o markitdown puxa pandas, pdfminer e magika/
// onnxruntime. Misturar isso com faster-whisper/piper/torch arrisca trocar versões de numpy/onnxruntime
// que a voz usa. Aqui o pior caso é o conversor não subir.
//
// Só a máquina do HUB precisa disto (as máquinas remotas recebem o Markdown pronto).
//
// Uso:  npm run install:markitdown
//       node scripts/install-markitdown.mjs [--python <caminho>]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Versão fixada: o conversor do Hub foi validado com ela (2026-12-10). Subir = testar de novo. */
const PACKAGE = "markitdown[pdf,docx,pptx,xlsx,xls]==0.1.10";
const IS_WIN = process.platform === "win32";
const venv = join(process.env.JARVIS_HOME || homedir(), ".jarvis", "venvs", "markitdown");
const venvPython = IS_WIN ? join(venv, "Scripts", "python.exe") : join(venv, "bin", "python");

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit", encoding: "utf8", windowsHide: true });
  return { ok: r.status === 0 && !r.error, stdout: String(r.stdout || "").trim(), error: r.error };
}

/** Python >= 3.10 (piso do markitdown). JARVIS_PYTHON ou --python vencem; senão, os nomes usuais. */
function findPython() {
  const flag = process.argv.indexOf("--python");
  const explicit = flag > 0 ? process.argv[flag + 1] : process.env.JARVIS_PYTHON;
  // No Windows `python3` costuma ser o atalho da Microsoft Store (abre a loja): `python` vem antes.
  const candidates = explicit ? [[explicit]] : IS_WIN ? [["python"], ["py", "-3"]] : [["python3"], ["python"]];
  for (const [cmd, ...pre] of candidates) {
    const r = run(cmd, [...pre, "-c", "import sys; print('%d.%d' % sys.version_info[:2])"], { capture: true });
    if (!r.ok) continue;
    const [maj, min] = r.stdout.split(".").map(Number);
    if (maj === 3 && min >= 10) return { cmd, pre, version: r.stdout };
    console.error(`  ${[cmd, ...pre].join(" ")} é Python ${r.stdout} — o markitdown exige 3.10 ou mais novo.`);
    if (explicit) break;
  }
  return null;
}

console.log(`\nmarkitdown para o Jarvis → ${venv}\n`);
if (!existsSync(venvPython)) {
  const py = findPython();
  if (!py) {
    console.error("\nNão achei um Python 3.10+ utilizável. Instale o Python 3.12 e rode de novo (ou use --python <caminho>).\n");
    process.exit(1);
  }
  console.log(`Criando o venv com ${[py.cmd, ...py.pre].join(" ")} (Python ${py.version})…`);
  mkdirSync(join(venv, ".."), { recursive: true });
  if (!run(py.cmd, [...py.pre, "-m", "venv", venv]).ok) { console.error("\nFalha ao criar o venv.\n"); process.exit(1); }
} else {
  console.log("Venv já existe — atualizando a instalação.");
}

console.log(`Instalando ${PACKAGE}…`);
if (!run(venvPython, ["-m", "pip", "install", "--disable-pip-version-check", "--upgrade", PACKAGE]).ok) {
  console.error("\nO pip falhou (veja acima). O Hub continua funcionando sem a conversão.\n");
  process.exit(1);
}

const check = run(venvPython, ["-c", "import markitdown; print(getattr(markitdown, '__version__', '?'))"], { capture: true });
if (!check.ok) { console.error("\nInstalou, mas o import do markitdown falhou.\n"); process.exit(1); }
console.log(`\n✔ markitdown ${check.stdout} pronto. O Hub passa a converter os documentos anexados no próximo envio`);
console.log("  (não precisa reiniciar: o conversor procura o venv a cada documento).\n");
