/**
 * Acesso de leitura (e, neste computador, de criação de arquivo) que o Hub entrega às ferramentas de conversa (buscar/ler sessão, ler arquivo),
 * já amarrado ao aparelho/dono que pediu — a permissão de cada sessão e máquina é checada do lado
 * do Hub, não aqui. As ferramentas só formatam e aplicam a política de leitura.
 */

export interface SessionFinding {
  runnerId: string;
  machine?: string;
  id: string;
  title: string;
  agent: string;
  cwd: string;
  updatedAt: number;
  snippet?: string;
}

export interface SessionScope { runnerId: string; cwd: string }

export interface SessionReadMessage { role: string; text: string; ts?: number }

export interface JarvisReaderAccess {
  /** Com `query`: busca no conteúdo (índice). Sem `query`: lista por recência. `scopes` restringe a pastas. */
  searchSessions(input: { query?: string; scopes?: SessionScope[]; runnerId?: string; agent?: string; since?: number; limit: number }): Promise<{ sessions: SessionFinding[]; warnings: string[] }>;
  /** `runnerId` ausente: procura a sessão nesta máquina e depois nas outras. */
  readSession(input: { sessionId: string; runnerId?: string }): Promise<{ found: boolean; runnerId?: string; machine?: string; title?: string; agent?: string; cwd?: string; messages: SessionReadMessage[]; error?: string }>;
  readFile(input: { runnerId: string; path: string }): Promise<{ ok: boolean; path: string; content?: string; truncated?: boolean; size?: number; error?: string }>;
  /** Pastas de projeto conhecidas daquela máquina (o que a leitura de arquivo pode alcançar). */
  allowedRoots(runnerId: string): string[];
  /** Id desta máquina (a do Hub): nela a conversa lista, lê e cria arquivos fora dos projetos. */
  localRunnerId: string;
  /** Pasta do usuário neste computador (para `~`). */
  homeDir(): string;
  /** Lista uma pasta NESTE computador (caminho já conferido pela guarda). */
  listFolder(input: { path: string }): Promise<{ ok: boolean; path: string; entries?: FolderEntry[]; truncated?: boolean; error?: string }>;
  /** Cria um arquivo NESTE computador. Nunca sobrescreve: se o nome existe, grava como "-2", "-3"… e devolve o caminho final. */
  writeFile(input: { path: string; content: string }): Promise<{ ok: boolean; path: string; error?: string }>;
  /** Última pasta usada nesta conversa (listada ou onde algo foi salvo): base de "a pasta anterior". */
  currentFolder(): string | undefined;
  rememberFolder(path: string): void;
}

export interface FolderEntry { name: string; dir: boolean; size?: number; mtime?: number }
