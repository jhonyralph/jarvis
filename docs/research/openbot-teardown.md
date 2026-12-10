# OpenBot (CopilotKit) — teardown e o que vale trazer para o Jarvis

**Data:** 2026-12-10 · **Alvo:** [CopilotKit/OpenBot](https://github.com/CopilotKit/OpenBot), commit `067c134`
(MIT, TypeScript/bun, ~15k estrelas, ativo). Não confundir com `meetopenbot/openbot` (358 estrelas,
parado desde 07/2026) nem com o OpenClaw.

**Método:** clone raso lido (nada executado), em 4 frentes paralelas — agentes/harness, governança/
computador, proatividade/memória, clientes/operação — cada uma cruzada com o código do Jarvis.
Marcação: **[lido]** = visto em doc/spec/código; **[inf]** = inferência; **[fechado]** = só existe
na imagem do servidor ou no CopilotKit Intelligence, sem como verificar.

---

## 0. O que é, e o que é aberto de verdade

Plataforma **enterprise** de "colegas de trabalho IA": cada Bot tem nome, instruções, um computador
próprio (contêiner com Chromium, logins, shell, arquivos), rotinas, memória, skills, apps (MCP),
aprovações e trilha de auditoria. Qualquer agente que fale **AG-UI** vira Bot. Toda ação passa por um
**gateway** que resolve o alvo → decide por política **Cedar** (fail-closed) → grava auditoria → só
então executa. Clientes: web (React 19), desktop Tauri, mobile Expo, Slack/Teams/SMS.

**O "open source" é a casca.** No repo estão os clientes, agentes de exemplo (`agent-*`), a spec
OpenAPI/AsyncAPI e a documentação. **O servidor, o computador dos bots e o supervisor vêm como imagens
prontas** (`ghcr.io/copilotkit/openbot*`, `backend-images.env`), e o CI dispara a checagem "server
serves this commit" num **repositório privado** (`.github/workflows/ci.yml:1565-1640`) [lido].
**Memória, threads duráveis e Automatic Learning** ficam no **CopilotKit Intelligence**, licença
separada (avaliação de 30 dias no desktop, produção paga) [lido]. A edição pessoal sobe tudo em
Docker/Podman + k3d (~40 GB de WSL2 no Windows, 4 CPU/4 GiB livres, login CopilotKit obrigatório).

Consequência: do servidor dá para aproveitar **comportamento e contrato** (docs + spec), não código.

---

## 1. O que vale trazer — ranking

Esforço: P (horas), M (1–3 dias), G (semana+).

> **Status (2026-12-10, sem commit):** itens **1, 2 e 3** implementados — cofre fora do env dos
> filhos (`childProcessEnv` em `secret-vault.ts`, aplicado em CLIs, jobs `jarvis-run`, terminal e `!cmd`);
> travas de rotina (`dueSlot`, `validateRoutineCron`, `recordOutcome` em `routines.ts`: 10 falhas
> seguidas desligam, piso de 5 min, teto de 25 ligadas, graça de 15 min); auditoria de
> `permission_decision` + `iniciador=` nas ações de browser/escrita (`apps/hub/src/turnInitiator.ts`)
> + camada em toda recusa do browser. Limite conhecido: em rotina de máquina REMOTA só o despacho
> conta (o erro do turno remoto chega ao Hub sem `sessionId` e é descartado — bug à parte).

| # | Ideia | Por que no Jarvis | Esforço |
|---|---|---|---|
| 1 | **Fechar o vazamento do cofre no env dos CLIs** (ver §2.1) | Toda sessão local da máquina do Hub enxerga os segredos do cofre | P |
| 2 | **Travas de rotina**: desligar após 10 falhas seguidas (1 aviso só; limite de plano não conta), piso de intervalo + teto de ativas, janela de graça p/ disparo perdido durante boot/update | O próprio código registra o sintoma: "146 avisos no log" (`apps/hub/src/index.ts:5352`), "a rotina da Deel ficou 4 meses assim" (`packages/core/src/routines.ts:46`); `MINUTE_STEPS` aceita 1 min (`routines.ts:113`); `isDue` só casa o minuto exato (`routines.ts:52`) | P |
| 3 | **Auditoria honesta**: auditar `permission_decision` (§2.2), gravar o **iniciador** (dono / voz / rotina / job em 2º plano / auto-continuação) em ações de browser e escrita, e toda recusa dizer qual camada/regra decidiu | Separa "eu pedi" de "rodou sozinho"; hoje a decisão de permissão nem vai ao `audit.log` | P |
| 4 | **Portão por tipo de ação** (enviar, apagar, pagar, publicar, credencial) pelo rótulo do botão / verbo da tool — vale **mesmo com "Deixar a IA dirigir"** ligado; pagamento/credencial viram "faça você" | O nível 3 do `jarvisbrowser` hoje clica qualquer coisa por 30 min no browser logado do dono (`packages/core/src/browser-agent.ts:76-87`); o snapshot já traz papel+nome de cada ref | P/M |
| 5 | **Cartão de permissão com "Permitir nesta sessão"** (+ linha "Desligar") e argumentos legíveis (destinatário/assunto) em vez de JSON cru | Sem escopo, o modo manual pergunta tudo e por isso o padrão virou `bypass` (`agents.ts:61-65`); cartão atual: `apps/hub/web/app.js:1948-1975` | M |
| 6 | **"Take the wheel" + campo secreto** no perfil `agent`: a IA pede ajuda (login/2FA/CAPTCHA), as ações dela são **recusadas** enquanto o dono dirige, "Devolver" retoma o turno; `browser_fill_secret` — o dono digita no celular, o runner insere via CDP, a IA recebe só "preenchido (N)" | Resolve o login do perfil sem logins *por design*; `Input.insertText` já existe (`browser-agent.ts:537`); o spec BRW-IDE-00:244 já previa o problema. O OpenBot **descontinuou em 08/12/2026** a extensão que deixava o bot agir no browser logado da pessoa e convergiu para isto | M + P/M |
| 7 | **Rotina (e skill) pedida em uma frase, via ORC-01**: `jarvis_prepare_routine` com o contrato de leitura que não grava — `ready` / `needsMore` / `refused` / `notRoutine`, recusa **sem arredondar** — + modo "só avisar se houver algo" (resultado `quiet` não manda push) | Hoje rotina só nasce pelo formulário (`index.ts:5360`); nenhuma das 7 tools do registro é de rotina (`packages/core/src/jarvis-tools.ts:49-100`); pedir rotina por voz é o caso natural | M |
| 8 | **Mostrar/falar os "progress updates" do Claude** — blocos de thinking com texto escrito para a pessoa nos modelos 5.5 | Jarvis descarta o texto (`agents.ts:1518`, `:2452` → `{kind:"thinking"}` vazio). Ataca o silêncio da voz em tarefa longa. **Hipótese a validar** (§4) | P |
| 9 | **Verificação "terminou de verdade?"** para execuções sem ninguém olhando: promessa sem ação / passo devolvido que a IA podia fazer → continua o mesmo turno, no máx. 2×, recado fora do histórico | Reaproveita o ponto pós-turno do detector de decisões (`index.ts:7816`); ataca "prometer e não fazer" | M |
| 10 | **Contrato de delegação**: briefing tipado (`constraints`, `expecting`) em `jarvis_delegate`/`jarvis_prepare_new_work`; tool de **parar** sessão nomeada; resultado do delegate em background **voltando à sessão de origem**; regras do `DELEGATING_GUIDANCE` (entregável novo = tarefa nova; "também" ≠ follow-up) | `delegate.ts:171` deixa o resultado só no painel; ORC-01 §4.5 não tem stop | P + M |
| 11 | **O Jarvis explica e opera o Jarvis**: guia de telas versionado no repo + `jarvis_how_do_i` com `doneBy: tool / byHand(motivo) / notYet`, busca em docs **curados** (não `docs/specs`), teste que falha se uma seção do PWA não tiver entrada | ORC-01 §1.1 já registra que o Live "não consegue explicar capacidades instaladas" | M |
| 12 | **Snapshot de `~/.jarvis` amarrado ao update** + rollback que restaura dados + "nunca descer de versão depois que os dados migraram"; **teste de upgrade a partir da tag anterior** com store real | Rollback de crash restaura código, não dados; a store migra implicitamente (`packages/core/src/store.ts:145-180`) sem versão de esquema | M + M |
| 13 | **Jornadas com tempo típico** (alerta local quando update de runner / boot do Hub / despacho de voz passa de 3× o típico) + **"Coletar diagnóstico"** na bandeja, tudo passado pelo `execution-redact` | Os incidentes de runner preso, boot de 170–200 s e fila travada viraram incidente por falta desse sinal | M + P/M |

**Menções:** fato proposto pela IA nasce **não revisado** e não é usado até o dono confirmar (P–M);
pausa automática de proativos sem resposta há 14 dias (P); nível de notificação por rotina/sessão
("tudo / só o que precisa de mim / nada") e log de entregas de push (P); quarentena local de testes
instáveis (1 retry + `flaky.json`, sai após N passes) (M); casos de teste em JSON compartilhados entre
lógica duplicada TS↔PowerShell (`bootRollbackDecision`) (P); sugestão de risco a partir de
`readOnlyHint`/`destructiveHint` do MCP ao conceder grant (P).

---

## 2. Buracos do Jarvis que a comparação revelou (verificados por leitura, não por execução)

### 2.1 Segredos do cofre herdados pelas IAs locais
- O Hub injeta `~/.jarvis/hub/secrets.json` no **próprio** `process.env` no boot
  (`apps/hub/src/index.ts:698-702`, `packages/core/src/secret-vault.ts:82-89`) e na gravação pela UI
  (`index.ts:11538-11539`).
- O Hub **também é runner** (`index.ts:13184`: "it spawns local agent CLIs") e `spawnCli` sobe
  Claude/Codex **sem `env`** (`packages/core/src/agents.ts:2960-2966`) → o filho herda tudo. Um `env`
  no Bash de qualquer sessão local mostra os `JARVIS_SECRET_*`.
- O desenho do cofre diz que o `secretRef` é o contrato de **conexões e fontes pessoais**, não das
  CLIs (`secret-vault.ts:4-6`).
- **Correção provável:** montar o env do `spawnCli` sem os nomes em `vaultEnvOwned`. **Antes**,
  confirmar se algum MCP lançado pela CLI depende dessas variáveis (ex.: ponte de tarefas).

### 2.2 Decisões de permissão não auditadas
`permission_decision` resolve a pendência e retorna sem `auth.audit(...)` (`index.ts:10493-10501`);
o mesmo no caminho remoto (`index.ts:4100-4107`). Aprovar/negar/expirar no modo manual não deixa rastro.

---

## 3. O que já temos (ou é melhor no Jarvis) e o que não serve

**Já temos / melhor:** uso da **assinatura** Claude/Codex (o OpenBot reimplementa o OAuth do
`claude setup-token` e um proxy Python para o Codex — o Jarvis só roda as CLIs logadas); rotina roda
"como o dono" com política adaptativa (`routines.ts:47`, `index.ts:5308-5323`); anti-spam proativo
(PAC-23 tem silêncio, `maxPerDay`, cooldown, dedupe — mais rico que o OpenBot); preview + confirmação
correlacionada do ORC-01 (mais rígido que as "settings tools"); cofre de conexões **sem conta padrão**
(o OpenBot tem "conta padrão", que o Jarvis proibiu de propósito); grant MCP explícito e fail-closed
(`jarvis-plugin-mcp.ts`); UI ao vivo do Hub = todo update já é "crítico" (o OpenBot precisa de
`critical-update.json` no Expo); quarentena de runner por versão de protocolo; voz (wake word, STT/TTS
local, GPT-Live por WebRTC — o OpenBot só tem ditado + Realtime); push sem o loop de registro que o
OpenBot sofreu; loopback + token por turno no CDP.

**Não serve (pessoal ≠ enterprise):** Docker/k3d na edição pessoal; AG-UI e plugar LangGraph/Mastra/
CrewAI; motor Cedar e console what-if; contêiner por bot, supervisor, egress proxy, gVisor; Slack/
Teams/SMS (exige URL pública — quebra o modelo só-Tailscale); janela de API de 12 meses, oasdiff,
"server serves this commit"; telemetria PostHog; security floor assinado; corte de tools por skill;
1Password autofill (só Mac); Chief of Staff completo; metas por evento do GitHub (git/PR fora de
escopo desde o teardown do Orca).

**Vale estudar, sem pressa:** Teach a Bot (gravar passos + narração → skill; formato do passo com alvo
estável, requisição que "salvou" e hash de segredo — mas a metade inteligente é fechada) (G);
Automatic Learning como ciclo "job propõe skill → dono aprova → `framework_save`", **sem** a
auto-aprovação que a edição pessoal liga por padrão (risco de prompt injection vindo das sessões) (G);
componentes de UI no chat via bloco cercado ` ```jarvis-ui ` com catálogo fixo, no padrão do
` ```jarvis-run ` (M); revisor de permissões por modelo validado por **replay contra decisões
passadas** — ou só expor o modo `auto` do Claude Code (M/P); troca de sessão do Live perto do limite
de duração (confirmar limites da API `/v1/live` antes) (M); teto de passos para execução sem ninguém
olhando (`--max-turns`, não verificado na CLI instalada).

---

## 4. Hipóteses que precisam de teste antes de virar trabalho

1. **Progress updates (#8):** o OpenBot afirma (`agent-claude-sdk/src/progress.py`) que o Claude
   Code ≥ 2.1.325 pede `thinking.display:"updates"` para Opus/Sonnet 5.5, e que o texto do bloco de
   thinking é uma frase para a pessoa. Validar num turno real que o `stream-json` da CLI instalada
   traz esse texto.
2. **`ANTHROPIC_API_KEY` ganhando da assinatura:** o harness do OpenBot recusa subir com as duas
   credenciais "porque a chave ganha e cobra em silêncio". O Jarvis não checa essa variável no
   ambiente das CLIs. Precedência não testada com o login interativo — conferir se alguma máquina tem
   a variável definida.
3. **Snapshot do system prompt no `--resume`:** o OpenBot usa `--system-prompt-snapshot off`
   porque o Claude Code congelaria o system prompt no primeiro request. Se valer para
   `--append-system-prompt`, mudanças no `BACKGROUND_JOB_STEERING` não chegam a sessões antigas.
4. **Dono já consegue digitar na aba do perfil `agent`:** `browserRelay.ts:354-357` roteia
   `browser_input` só por `pageId` [inf] — se for verdade, o "take the wheel" (#6) é menor do que parece.
5. **Erros devolvidos como resposta:** o OpenBot classifica `rate_limit`/`billing_error`/
   `authentication_failed` que o Claude Code entrega como texto; o Jarvis só olha `result.is_error`
   (`agents.ts:301`).

## 5. Referências principais (no clone)

`README.md`, `app/PRODUCT.md`, `AGENTS.md`, `docs/{architecture,approvals,routines,proactivity,
automatic-learning,how-openbot-works,using-openbot,personal-edition,agent-frameworks,coworkers,
desktop-updates,api-versioning,TELEMETRY,web-research}.md`, `api/openapi/*.yaml`,
`agent-claude-sdk/src/{main,adapter,progress}.py`, `shared/{orchestration,asking-rule,what-if}.ts`,
`app/src/components/settings-tools/`, `extension/README.md`, `mobile/src/critical-update.ts`,
`docker-compose.yml`, `backend-images.env`.
