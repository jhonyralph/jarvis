import { accessSync, chmodSync, constants, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * No macOS o node-pty não executa o shell direto: ele lança o binário `spawn-helper`, que vem pronto
 * no pacote. O node-pty 1.1.0 foi publicado com esse arquivo SEM bit de execução (0644) e o
 * postinstall dele não corrige, então todo terminal morre com "posix_spawnp failed.".
 *
 * O conserto é feito ao ABRIR o terminal, e não num passo de instalação, porque cada atualização da
 * máquina roda `npm ci` e devolve o arquivo ao estado original. Custa um stat por abertura.
 *
 * Devolve os arquivos corrigidos. Fora do macOS não há spawn-helper em uso: não faz nada.
 */
export function ensureSpawnHelperExecutable(
  root: string = dirname(createRequire(import.meta.url).resolve("node-pty/package.json")),
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string[] {
  if (platform !== "darwin") return [];
  const fixed: string[] = [];
  // Os mesmos diretórios em que o loader do node-pty procura o módulo nativo.
  for (const dir of ["build/Release", "build/Debug", `prebuilds/${platform}-${arch}`]) {
    const helper = join(root, dir, "spawn-helper");
    if (!existsSync(helper)) continue;
    try { accessSync(helper, constants.X_OK); continue; } catch { /* sem execução: corrige abaixo */ }
    try { chmodSync(helper, (statSync(helper).mode & 0o777) | 0o111); }
    catch (error: any) {
      throw new Error(`o spawn-helper do node-pty está sem permissão de execução e não pôde ser corrigido (${error?.code ?? error}); rode: chmod +x "${helper}"`);
    }
    fixed.push(helper);
  }
  return fixed;
}
