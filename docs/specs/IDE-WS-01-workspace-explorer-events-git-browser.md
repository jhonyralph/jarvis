---
feature_id: IDE-WS-01-workspace-explorer-events-git-browser
tldr: "Workspace compartilhado com explorer orientado a eventos, operações seguras de arquivos, diff Git e navegação configurável."
title: "Workspace, Explorer, Git e Browser integrados"
owner: "Jonathan / Codex"
status: approved
risk_level: high
stack: node
services_affected: [core, protocol, hub, runner, web, desktop, mobile, docs]
dependencies: [BRW-IDE-00-remote-browser-and-ide, DSK-01-12-desktop-design-mode]
schema_required: false
schema_dependencies: []
links:
  roadmap: "../ARCHITECTURE.md"
  design: "Confirmações do usuário em 2026-12-04 sobre o recorte Workspace/Explorer/Browser"
  adr: "N/A"
approval_evidence: "Usuário confirmou o fatiamento completo, a opção B compartilhada entre plataformas, owner-only com raízes explícitas, browser do sistema padrão, perfil Jarvis persistente, diff Git completo, links por máquina e recursos completos do navegador; depois confirmou que a implementação poderia começar integralmente."
---

# Executable spec

## 0) Meta

O Jarvis passa a tratar arquivos, projetos, Git e links como um workspace vivo, não como uma lista
calculada apenas quando o usuário abre uma pasta. O núcleo é compartilhado por Hub, Runner, PWA,
Capacitor/Android e Electron; integrações nativas apenas ampliam o que o ambiente consegue fazer.

## 1) Objetivo e anti-escopo

### 1.1 Resultado de valor

- O explorer mantém raízes adicionadas explicitamente, projetos ativos e links rápidos por máquina.
- Criação, edição, renomeação, exclusão, cópia, recorte, colagem e mudanças externas aparecem como
  eventos incrementais; a UI não precisa ser recarregada para descobrir um arquivo novo.
- O usuário abre arquivos dentro ou fora do projeto, edita texto com o conflito existente e executa
  operações comuns com confirmação para destruição.
- O usuário consulta working tree, staged, HEAD contra pai e qualquer commit que realmente toque o
  arquivo; commits sem alteração no arquivo não aparecem como comparações falsas.
- Links e arquivos abrem no sistema por padrão ou no browser Jarvis configurável. O perfil Jarvis é
  isolado e persistente entre reinícios, sem cookies pessoais do Chrome/Edge.
- O histórico troca a máquina e o projeto ativo da conversa selecionada, sem impedir seleção manual
  de uma máquina/projeto.

### 1.2 Anti-escopo explícito

- Não há acesso irrestrito ao disco: somente raízes adicionadas explicitamente pelo owner em cada
  máquina; o runner recusa caminhos fora dessas raízes, inclusive por symlink.
- Links rápidos são locais à máquina e não sincronizados pelo Hub.
- A integração Git é somente leitura: não oferece stage, commit, reset, checkout ou push.
- “IDE” aqui significa explorer, editor leve, busca, operações de arquivo, diff e terminal existente;
  não inclui LSP, IntelliSense, debugger, formatter ou substituição do code-server.
- Clipboard entre máquinas não é criado nesta fatia; copiar/colar local usa o sistema quando possível
  e o fallback interno fica limitado à mesma máquina/workspace.
- O browser Jarvis não recebe cookies do browser pessoal nem vira um proxy de credenciais.

## 2) Invariantes

1. Toda operação de workspace é owner-only, auditável e associada a `runnerId` e raiz autorizada.
2. A raiz é canonicalizada; `..`, separadores alternativos, junctions e symlinks não podem escapar.
3. Eventos são versionados, ordenados por `seq` por máquina e podem ser reaplicados após reconnect;
   uma listagem completa é o fallback quando o watcher perde eventos.
4. A UI tolera runner antigo: recursos aparecem somente quando a capability foi anunciada; o explorer
   atual continua funcionando com `listdir`/`readfile` antigos.
5. Nenhum conteúdo de arquivo, cookie, senha ou segredo entra no log de auditoria.
6. Um commit Git só é mostrado como candidato quando `git diff <commit> -- <path>` tem mudança ou
   quando o commit é `HEAD`/pai solicitado por uma comparação explícita.
7. O browser do sistema é o padrão. O browser Jarvis usa partição/perfil estável e isolado, e o mesmo
   perfil é reutilizado após fechar e reabrir o app.

## 3) Contratos

### 3.1 Workspace e eventos

O protocolo adiciona mensagens aditivas:

- `workspace_list` → `workspace_state`: raízes, projeto ativo, links rápidos e capability.
- `workspace_add`, `workspace_remove`, `workspace_activate`, `workspace_link_set` → estado atualizado.
- `workspace_watch` → `workspace_event` com `created`, `changed`, `deleted`, `renamed` ou `resync`.
- `fileop` → `fileop_result` para `copy`, `cut`, `paste`, `rename`, `mkdir`, `create`, `delete`.
- `git_file_status`, `git_file_diff`, `git_file_history` → resultados somente leitura.

Todos os pedidos têm `reqId`; as respostas carregam `runnerId`, `rootId`/caminho normalizado e erro
estruturado. Eventos carregam `rootId`, `path`, `oldPath?`, `kind`, `seq` e `at`.

### 3.2 Git

O serviço usa o CLI Git local do runner, sem shell concatenado: argumentos são passados como array,
com `--` antes do caminho. A resposta distingue `clean`, `modified`, `staged`, `untracked`, `deleted`
e `unmerged`, inclui diff textual limitado e histórico de commits que tocam o caminho.

### 3.3 Browser e links

`openTarget` é uma decisão de cliente: `system` (default), `jarvis` ou `ask`. Electron usa bridge
auditada para o browser Jarvis; PWA/Android podem usar `window.open`/intent do sistema e o browser
remoto existente quando explicitamente selecionado. O perfil Jarvis é persistente, recebe downloads e
seleção de arquivo com o consentimento do owner e suporta múltiplas abas.

## 4) Fluxos e bordas

1. Primeiro uso: nenhuma raiz existe; o UI mostra “Adicionar pasta” e não varre a home inteira.
2. Uma raiz é removida enquanto um arquivo está aberto; a aba vira somente leitura e mostra a origem.
3. O watcher perde permissão ou recebe overflow; envia `resync` e a UI refaz a listagem daquela raiz.
4. Dois clientes colam/renomeiam o mesmo arquivo; o segundo recebe conflito idempotente, sem apagar o
   destino silenciosamente.
5. O caminho aponta para symlink/junction fora da raiz; leitura e escrita são recusadas.
6. Arquivo binário, grande ou UTF-16; o viewer informa o motivo e não oferece edição destrutiva.
7. Git não está instalado, a pasta não é repositório ou o caminho está em `.git`; a resposta é
   “indisponível”/“fora do repositório”, nunca uma lista inventada.
8. Commit selecionado não toca o arquivo; a UI não cria uma comparação vazia e informa o motivo.
9. Runner antigo/reconexão: o cliente mantém a última árvore e pede snapshot quando a capability não
   existe ou o `seq` tem salto.
10. Browser Jarvis é fechado/reaberto; a sessão usa a mesma partição persistente, mas nunca o perfil
    pessoal do sistema.
11. Link `javascript:`, `file:` ou esquema desconhecido; é recusado e não passa ao sistema.
12. Download/upload sem permissão; o browser mostra erro local e não envia dados ao Hub sem ação do
    owner.

## 5) Cenários Gherkin

```gherkin
Cenário: arquivo criado aparece sem atualizar a página
  Dado que uma raiz explícita está aberta no explorer
  Quando um arquivo é criado pelo terminal nessa raiz
  Então a UI recebe workspace_event created e exibe o arquivo

Cenário: copiar e colar permanece dentro das raízes permitidas
  Dado que o owner selecionou um arquivo dentro da raiz A
  Quando cola em uma pasta da raiz B
  Então o arquivo é copiado para B e o resultado informa a origem e o destino

Cenário: symlink externo é recusado
  Dado que um link dentro da raiz aponta para fora dela
  Quando o owner tenta abrir ou copiar o alvo
  Então o runner recusa com FORBIDDEN_ROOT e não lê o destino

Cenário: diff de commit sem alteração não aparece
  Dado que um commit válido não tocou o arquivo selecionado
  Quando o owner abre o histórico Git do arquivo
  Então esse commit não é oferecido como comparação

Cenário: browser Jarvis preserva login do próprio perfil
  Dado que o owner abriu o browser Jarvis e fez login nele
  Quando fecha e reabre o shell
  Então o mesmo perfil persistente é usado e o perfil pessoal do sistema não é acessado
```

## 6) Plano de implementação

1. Criar contratos puros de workspace, operações e Git em `packages/core/src/` e testes temporários.
2. Adicionar mensagens e capability aditivas em `packages/protocol/src/runner.ts`.
3. Implementar allowlist, operações, Git e watcher no Runner; responder snapshot/eventos.
4. Adicionar roteamento owner-only no Hub local/remoto e auditoria sem conteúdo sensível.
5. Evoluir o explorer web para raízes, eventos, menu de operações, Git e links configuráveis.
6. Habilitar menu contextual nativo do Electron e bridge para open target/browser persistente.
7. Adaptar mobile ao mesmo cliente e ao fallback do sistema; sincronizar documentação.
8. Executar typecheck, testes unitários, e2e aplicável, revisão de diff e cenários adversariais.

## 7) Verificação executável

| Área | Comando/checagem | Critério |
|---|---|---|
| Contratos/core | `npm test -- ...workspace...` | operações, segurança, Git e eventos verdes |
| Tipos | `npm run typecheck` | zero erro TypeScript |
| Suíte | `npm test` | zero regressão |
| UI | `npm run test:e2e` + inspeção manual | explorer, link e histórico preservados |
| Segurança | grep de logs/paths + testes de symlink/raiz | owner-only e containment comprovados |
| Desktop/mobile | testes existentes e build quando toolchain disponível | fallback honesto e sem quebrar shells |

## 8) Ambiente e dependências

Node `>=22`, npm workspaces, TypeScript strict, Electron fora do workspace, Capacitor fora do
workspace. Git e navegador local são capacidades opcionais e precisam ser detectados em runtime.
