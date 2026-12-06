---
feature_id: VOZ-03-listener-ownership-and-orchestrator
tldr: "Um único listener eleito por lease/fencing e um orquestrador Hub que roteia contexto e skills."
title: "Eleição do listener e orquestração central do Jarvis"
owner: "Jonathan / Codex"
status: approved
risk_level: high
stack: fullstack
services_affected: [hub, voice-services, web, protocol, cli, runners]
dependencies: [VOZ-02-voz-no-hub]
schema_required: false
schema_dependencies: []
links:
  roadmap: "Decisão do dono em 2026-12-06; breakdown aprovado no turno atual"
  design: "Um listener ativo por Hub; seleção do listener separada do Runner de execução; orquestrador híbrido"
  adr: "N/A — esta especificação registra a decisão arquitetural aprovada"
approval_evidence: "O dono aprovou a abordagem e o breakdown: único listener por lease/fencing, failover apenas entre dispositivos autorizados, comandos /voice e jarvis voice, orquestrador híbrido no Hub, computador primeiro e telefone depois."
revision_note: "Esta especificação estende VOZ-02. Ela não reintroduz arbitragem entre vários listeners nem altera o wake word; o telefone foreground usa o mesmo lease, enquanto o wake em segundo plano continua fora."
---

# Executable spec

## 0) Meta

O Hub será a autoridade de eleição do dispositivo que escuta. Em cada Hub haverá no máximo um
listener com lease válido; o listener pode ser o próprio Hub ou um computador autorizado. A troca
usará handoff, expiração e fencing, para impedir que um processo antigo continue produzindo eventos
aceitos depois da transferência.

O dispositivo que escuta e o Runner que executa uma tarefa são seleções independentes. Uma fala
capturada no computador A pode ser executada no Runner B, mas somente se B estiver selecionado e
online.

Sobre essa base, o Hub terá um orquestrador híbrido. Comandos administrativos e de controle terão
rota determinística. Pedidos naturais consultarão um catálogo de skills, montarão o contexto mínimo
necessário e produzirão um plano estruturado para o Runner selecionado.

## 1) Contexto e objetivo

### 1.1 Problema verificado

VOZ-02 define o Hub como gateway de voz e o Runner selecionado como destino, mas não define a
propriedade persistente de qual dispositivo pode manter o microfone ativo. O Hub mantém clientes de
wake em memória e distribui configuração de voz aos listeners conectados; isso não é uma eleição
exclusiva com recuperação após reinício, transferência segura ou failover.

O código também separa sessões, contexto, comandos do Runner, skills e Runners sem uma camada única
que explique ao modelo quais capacidades estão disponíveis, qual sessão/projeto está em foco e qual
ação pode ser executada.

VOZ-01 prevê arbitragem entre múltiplos listeners por líder, proximidade ou confiança acústica.
Isso contradiz a decisão atual de manter somente um dispositivo escutando; essa arbitragem fica
adiada.

### 1.2 Objetivo

- escolher facilmente o dispositivo de escuta;
- controlar a escolha pela UI, pelo terminal e por slash command;
- transferir a escuta sem dois listeners aceitos;
- fazer failover somente para dispositivos autorizados;
- recuperar estado após reinício do Hub;
- manter listener e Runner de execução separados;
- permitir que o Jarvis use sessões, projetos, notícias, comandos e skills com contexto explícito;
- rejeitar capacidades inexistentes, argumentos inválidos e ações sem autorização.

### 1.3 Fora de escopo

- wake no Android com o app minimizado, fechado ou a tela bloqueada; o cliente Android foreground
  entra pelo mesmo lease, mas sua aceitação física fica separada do aceite do computador.
- mudança ou treinamento de wake word;
- arbitragem, proximidade, localização ou vários microfones ativos;
- Realtime permanente para detectar wake;
- substituição dos adaptadores de agentes ou dos Runners;
- colocar todo o histórico, todas as skills ou todos os arquivos no prompt;
- acesso irrestrito ao filesystem ou shell arbitrário;
- alta disponibilidade com dois Hubs ativos;
- commit, push, release ou APK.

## 2) Dual-source planning

### 2.1 Roadmap

Decisão do dono em 2026-12-06 e breakdown aprovado no turno atual:

- um listener ativo;
- lease, heartbeat, fencing e failover;
- comandos /voice e jarvis voice;
- listener separado do Runner;
- orquestrador híbrido no Hub;
- computador primeiro; telefone somente com o app aberto e pelo mesmo contrato de ownership.

### 2.2 Referências

- VOZ-02: gateway único, flowId, fallback e Runner selecionado.
- VOZ-01: épico de acompanhamento e voz em qualquer lugar; wake Android em segundo plano e
  arbitragem entre vários listeners continuam adiados.
- apps/hub/src/voiceIngress.ts: registry atual de flows e lease em memória.
- apps/hub/src/index.ts: wake_hello, wakeClients, voice_cfg e integração de voz.
- apps/hub/src/speechCommands.ts: parser determinístico existente.
- apps/hub/src/speechBridge.ts: fila central e saída de voz.
- packages/protocol/src/context.ts: ContextManifest.
- packages/protocol/src/runner.ts: RunnerInfo, command_list e transporte Hub/Runner.
- services/voice/wake_listener.py: listener local e handshake wake_hello.
- services/voice/README.md e docs/multi-runner.md: gateway e múltiplos Runners.

### 2.3 Gap scan

| Lacuna | Estado atual | Delta |
|---|---|---|
| Identidade do listener | Não há contrato exclusivo | Registro separado de runnerId |
| Eleição | Lease atual em memória | Estado durável, epoch e expiração |
| Transferência | Configuração distribuída aos conectados | Drain, ACK e fencing |
| Failover | Não há candidatos ordenados | Lista autorizada e prioridade |
| Controle | Não há contrato unificado | CLI, slash command e UI no mesmo serviço |
| Contexto | ContextManifest e command_list existem | Envelope e registry de skills |
| Destino | selected_runner_only já existe | Preservar o alvo no roteamento natural |
| Banco | Nenhuma migração necessária | Configuração durável existente do Hub |

### 2.4 Delta

Esta especificação adiciona ownership do microfone e uma camada de orquestração sobre VOZ-02. O
listener eleito é a única origem aceita para wake/capture; o Runner continua sendo a unidade de
execução. O contexto do orquestrador será curto, rastreável e filtrado por intenção.

## 3) Regras e invariantes

### 3.1 Ownership

- RN-03.1: há um Hub autoritativo para o escopo de ownership.
- RN-03.2: no máximo um deviceId possui lease válido para hub-wake.
- RN-03.3: todo evento de listener carrega leaseId e epoch; epoch diferente é rejeitado antes de
  criar ou avançar flowId.
- RN-03.4: o listener renova o lease e para de capturar quando o TTL local expira.
- RN-03.5: a troca aguarda ACK de parada ou lease expirado mais margem de segurança.
- RN-03.6: dispositivo online não vira listener sem autorização explícita.
- RN-03.7: listenerDeviceId não altera runnerId, sessionId ou cwd.
- RN-03.8: troca de listener não cancela flow já aceito.
- RN-03.9: reinício do Hub invalida leases anteriores antes de aceitar wake.
- RN-03.10: dispositivo registrado não é automaticamente candidato a failover.

### 3.2 Orquestração

- RN-03.11: /voice, sessões, máquinas e status usam rota determinística.
- RN-03.12: skill declara intenção, entrada, pré-condições, permissões, ferramentas, Runner
  compatível e confirmação.
- RN-03.13: somente contexto relevante é injetado.
- RN-03.14: plano conserva runnerId, sessionId e projeto; se faltar informação, pergunta.
- RN-03.15: o Hub valida permissão; o modelo não concede a própria permissão.
- RN-03.16: requestId/flowId impede redelivery duplicado.
- RN-03.17: capacidade inexistente gera indisponibilidade explícita.

### 3.3 Segurança e observabilidade

- RN-03.18: tokens, chaves, áudio e conteúdo privado não entram em logs de ownership ou skills.
- RN-03.19: seleção, autorização e failover exigem permissão de dono.
- RN-03.20: transferência, falha, failover e ação do orquestrador entram no audit log seguro.
- RN-03.21: active significa lease confirmado; starting, draining e failed não aparecem como ativos.

## 4) Contratos

Os nomes abaixo são contratos novos. Não são símbolos que já existam no código.

### 4.1 Ownership

~~~ts
type VoiceDeviceKind = "hub" | "desktop" | "android";
type VoiceDeviceLifecycle =
  | "offline" | "available" | "starting" | "active"
  | "draining" | "failed" | "disabled";
type VoiceLeaseState = "starting" | "active" | "draining" | "expired" | "revoked";
type VoiceOwnershipErrorCode =
  | "voice_device_not_found"
  | "voice_device_not_authorized"
  | "voice_transfer_in_progress"
  | "voice_no_failover_candidate"
  | "voice_lease_expired"
  | "voice_device_not_capable"
  | "voice_owner_required"
  | "voice_persistence_failed"
  | "voice_invalid_command";

interface VoiceDeviceCapabilities {
  wake: boolean;
  capture: boolean;
  foregroundOnly: boolean;
  realtimeClient: boolean;
}

interface VoiceDeviceRecord {
  deviceId: string;
  label: string;
  kind: VoiceDeviceKind;
  runnerId?: string;
  authorized: boolean;
  lifecycle: VoiceDeviceLifecycle;
  capabilities: VoiceDeviceCapabilities;
  lastSeenAt?: number;
  lastHeartbeatAt?: number;
  lastErrorCode?: VoiceOwnershipErrorCode;
  updatedAt: number;
}

interface VoiceLeaseRecord {
  leaseId: string;
  deviceId: string;
  epoch: number;
  state: VoiceLeaseState;
  issuedAt: number;
  expiresAt: number;
  lastRenewedAt: number;
}

interface VoiceOwnershipState {
  schemaVersion: 1;
  epoch: number;
  desiredDeviceId?: string;
  activeLease?: VoiceLeaseRecord;
  pendingRevocationDeviceIds?: string[];
  authorizedDeviceIds: string[];
  failoverEnabled: boolean;
  failoverOrder: string[];
  updatedAt: number;
}
~~~

Validações: IDs e labels não vazios e limitados; arrays sem duplicatas; failoverOrder é subconjunto
ordenado de autorizados; lease ativo pertence a autorizado; epoch é monotônico e persistente; nenhum
segredo ou caminho privado aparece no registro.

### 4.2 Frames Hub/listener

O transporte atual de wake será estendido com frames equivalentes a:

- voice_device_register;
- voice_lease_offer;
- voice_lease_ack;
- voice_lease_renew;
- voice_lease_revoke;
- voice_listener_event;
- voice_ownership_state (Hub → clientes de controle, com state + devices);
- voice_ownership_command (cliente autorizado → Hub, transportando o mesmo parser de /voice);
- voice_control_result (Hub → cliente que comandou);
- voice_state (estado do gate/alto-falante já existente, não confundir com ownership);
- voice_error.

Eventos sem leaseId/epoch válidos são rejeitados. O Hub não encaminha áudio recebido de device que
não seja o lease ativo. Register repetido não muda ownership sem handoff. Renew de lease revogado
manda estado expired e o processo para.

### 4.3 Controle

Terminal:

- jarvis voice status
- jarvis voice use <deviceId>
- jarvis voice off
- jarvis voice failover on|off
- jarvis voice allow <deviceId>
- jarvis voice revoke <deviceId>
- jarvis voice priority <deviceId> <position>

Chat:

- /voice status
- /voice use <deviceId>
- /voice off
- /voice failover on|off

Ambos usam o mesmo serviço e os mesmos erros: voice_device_not_found,
voice_device_not_authorized, voice_transfer_in_progress, voice_no_failover_candidate,
voice_lease_expired, voice_owner_required e voice_invalid_command.

Não haverá atalho que force dois devices ativos. Se o atual não responder, o Hub aguarda o timeout
seguro e só então assume o epoch seguinte.

### 4.4 Orquestrador

~~~ts
type OrchestratorRoute = "control" | "skill" | "clarify" | "reply" | "reject";
type SkillRisk = "read" | "write" | "destructive" | "external";
type ConfirmationPolicy = "never" | "on-risk" | "always";
type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };
type OrchestratorLocale = "pt-BR" | "en-US";

interface OrchestratorRequest {
  requestId: string;
  flowId?: string;
  sessionId?: string;
  actor: { userId: string; deviceId?: string; source: "user" | "voice" | "system" };
  text: string;
  locale: OrchestratorLocale;
  listenerDeviceId?: string;
  runnerId?: string;
  cwd?: string;
  createdAt: number;
}

interface SkillDescriptor {
  skillId: string;
  version: string;
  title: string;
  intents: string[];
  inputSchema: JsonObject;
  requiredCapabilities: string[];
  supportedKinds: Array<"hub" | "runner" | "client">;
  risk: SkillRisk;
  confirmation: ConfirmationPolicy;
  ownerOnly: boolean;
  enabled: boolean;
}

interface OrchestratorPlan {
  requestId: string;
  route: OrchestratorRoute;
  skillId?: string;
  arguments?: JsonObject;
  sessionId?: string;
  runnerId?: string;
  cwd?: string;
  contextRefs: string[];
  requiresConfirmation: boolean;
  reasonCode?: string;
}
~~~

arguments precisa ser validado pelo inputSchema da skill. Texto livre não é aceito como chamada de
ferramenta. O catálogo de skills não contém segredos.

### 4.5 Contexto

O envelope referencia, sem duplicar indiscriminadamente:

- ContextManifest, com turnId, sessionId, runnerId, agent e cwd;
- RunnerInfo e capabilities;
- command_list do Runner autenticado;
- sessão e projeto ativos;
- estado do listener;
- skills compatíveis com a intenção;
- aprovações e preferências relevantes.

Contexto temporário não deve ser persistido como histórico ou segredo de provider.

### 4.6 Persistência

O estado lógico de ownership será salvo pelo mecanismo durável de configuração já usado pelo Hub,
com chave e schemaVersion próprios. Não haverá DDL. A escrita deve ser atômica. Configuração
corrompida ou incompatível inicia com listener disabled e erro visível, nunca por heurística.

## 5) Fluxo

### 5.1 Registro e eleição

1. Hub carrega ownership.
2. Hub invalida leases anteriores e incrementa o epoch.
3. Device autenticado envia voice_device_register.
4. Hub registra VoiceDeviceRecord.
5. Se for desiredDeviceId e autorizado, começa handoff.
6. Hub envia offer com leaseId e epoch.
7. Device arma o listener somente após validar offer.
8. Device confirma active.
9. Hub persiste lease e publica voice_ownership_state.
10. Só eventos desse lease podem iniciar wake/capture.

### 5.2 Transferência

1. Dono usa voice use ou a UI.
2. Hub valida owner, registro, autorização e capabilities.
3. Lease atual entra em draining; novos flows são impedidos.
4. Hub envia revoke.
5. ACK encerra imediatamente; sem ACK, aguarda expiração mais margem.
6. Hub incrementa epoch, persiste desiredDeviceId e cria novo lease.
7. Novo device confirma active.
8. UI recebe estado final ou erro.
9. Flow já aceito mantém flowId, Runner e sessão originais.

### 5.3 Failover

1. Watchdog detecta heartbeat ausente.
2. Hub marca epoch expirado e rejeita eventos dele.
3. Failover desligado produz failed.
4. Failover ligado percorre failoverOrder.
5. Candidatos offline, não autorizados, incompatíveis ou transferindo são ignorados.
6. Primeiro candidato elegível recebe handoff.
7. Nenhum candidato produz no_listener_available.
8. runnerId nunca muda por causa do failover de escuta.

### 5.4 Orquestração

1. Hub recebe texto com requestId, sessão e origem.
2. Parser determinístico tenta comandos de controle.
3. Sem match, resolve sessão, projeto, Runner e capabilities.
4. Registry filtra skills por intenção, owner, risco e pré-condição.
5. Orquestrador retorna plano estruturado.
6. Hub valida skill, argumentos, permissões, confirmação e destino.
7. Control executa no Hub; skill de Runner vai ao runnerId explícito.
8. Clarify pergunta; reject informa indisponibilidade.
9. Resultado é salvo na sessão e no audit log seguro.

### 5.5 Casos de borda

1. Dois registers simultâneos: ambos ficam disponíveis, só um recebe lease.
2. Dois use simultâneos: somente a operação serializada mais recente emite o epoch final.
3. Listener antigo envia frame: rejeição por epoch.
4. Hub reinicia durante handoff: nenhum lease antigo é aceito.
5. Device perde rede: TTL local encerra captura antes do próximo takeover.
6. Failover sem candidato autorizado: failed explícito.
7. Runner muda durante flow: flow mantém alvo; próximo usa seleção nova.
8. Skill sem argumento: clarify.
9. Skill owner-only sem autorização: reject sem segredo.
10. Runner antigo sem skill: capability unavailable.
11. Notícias sem fonte: indisponibilidade explícita.
12. Redelivery do requestId: resultado conhecido, sem nova execução.

## 6) Critérios de aceitação

### Cenário 1 — somente um listener

~~~gherkin
Dado que A possui lease active
Quando B tenta registrar listener
Então B pode aparecer como available
Mas B não captura nem inicia flow até receber seu lease
~~~

### Cenário 2 — troca manual

~~~gherkin
Dado que A é ativo e B está autorizado
Quando o dono executa jarvis voice use B
Então A entra em draining e B só fica active após ACK ou expiração segura
E a UI exibe B como único listener ativo
~~~

### Cenário 3 — evento obsoleto

~~~gherkin
Dado que A perdeu o lease e B recebeu epoch posterior
Quando A envia wake com epoch antigo
Então o Hub rejeita o evento e não cria flow ou áudio
~~~

### Cenário 4 — failover autorizado

~~~gherkin
Dado que failover está ligado e B é o primeiro candidato
Quando o heartbeat de A expira
Então o Hub tenta B e só publica active após o ACK
E runnerId de execução não muda
~~~

### Cenário 5 — controle determinístico

~~~gherkin
Dado que o dono executa /voice status
Quando o parser recebe o comando
Então o Hub retorna ownership sem chamar o modelo
~~~

### Cenário 6 — contexto de sessão

~~~gherkin
Dado que a sessão pertence ao projeto X no Runner B
Quando o usuário faz um pedido natural relacionado a ela
Então o plano preserva sessionId, runnerId B e cwd de X
~~~

### Cenário 7 — skill ausente

~~~gherkin
Dado que nenhuma skill de notícias está disponível
Quando o usuário pede notícias
Então o Jarvis informa indisponibilidade e não inventa fontes
~~~

### Cenário 8 — ação de risco

~~~gherkin
Dado que uma skill é destructive
Quando o modelo produz um plano
Então o Hub exige confirmação antes do tool call
E redelivery do requestId não duplica a ação
~~~

## 7) Verificação executável

| Critério | Comando ou verificação | Resultado |
|---|---|---|
| Tipos | npm run typecheck | Sem erros |
| Suíte | npm test | Zero falhas; total observado registrado |
| Ownership | testes de register/use concorrentes | Um único epoch válido |
| Reinício | teste durante handoff | Lease antigo rejeitado |
| Listener | suíte Python de voz | renew, expiry, stop e reconnect passam |
| CLI | testes de jarvis voice | Mesmo resultado do serviço |
| Slash | testes de /voice | Sem chamada ao modelo |
| Orquestrador | fixtures de sessões, skills e capabilities | Plano correto ou clarify |
| Segurança | inspeção de logs/payloads | Sem token, chave, áudio ou PII sensível |
| Whitespace | git diff --check | Sem erro |

## 8) Plano de testes

### 8.1 Unitários

OwnershipState, epoch monotônico, serialização de use, TTL, stale event, parser, filtro de skills,
context envelope, deduplicação e preservação de Runner durante flow.

### 8.2 Integração

Hub/listener WebSocket; register/renew/revoke/reconnect; persistência/restart; Hub/Runner remoto;
command_list; ContextManifest; fallback local e selected_runner_only.

### 8.3 UI/E2E

Estados vazio, disponível, ativo, transferindo e falha; troca entre dois computadores; failover
ligado/desligado; não autorizado; listener separado do Runner; /voice em web desktop e mobile.

### 8.4 Regressão de IA

Preservação de sessão/projeto; notícias apenas com skill/fonte; pedido ambíguo gera pergunta;
skill ausente não é inventada; ação destrutiva pede confirmação; catálogo grande é filtrado.

## 9) Observabilidade

Eventos: voice_device_registered, voice_lease_offered, voice_lease_acknowledged,
voice_lease_renewed, voice_lease_revoked, voice_lease_expired, voice_transfer_started,
voice_transfer_completed, voice_failover_attempted, voice_failover_failed,
orchestrator_request_classified, orchestrator_plan_created, orchestrator_plan_rejected,
orchestrator_confirmation_requested, orchestrator_execution_started e
orchestrator_execution_completed.

Tags: requestId/flowId, deviceId, epoch sem token, sessionId, runnerId, skillId, route, result code
e elapsedMs. Não registrar texto completo, áudio, tokens, chaves ou argumentos sensíveis.

Métricas: tempo de handoff, tempo de failover, lease expirado, eventos stale rejeitados, planos
rejeitados, confirmações pendentes e execuções duplicadas evitadas.

## 10) Risco, rollback e feature flag

Riscos principais: listener antigo ignorar parada; handoff seguro aumentar latência; configuração
corrompida; confusão visual entre listener e Runner; modelo inventar capability; contexto excessivo;
reinício durante execução.

Mitigações: TTL local, epoch, margem de segurança, estado disabled em erro, labels separados,
schemas de skill, filtro por intenção e flowId idempotente.

Flags:

- voice_listener_ownership_v1;
- jarvis_orchestrator_v1.

Desligar as flags mantém o fluxo VOZ-02. A configuração nova é aditiva e versionada; rollback não
destrói autorização, prioridade ou auditoria. O listener sem lease não retorna silenciosamente ao
modo antigo.

### 10.1 Ambiente e bootstrap

- Stack: Node + TypeScript + Python + web.
- Comando canônico: npm test.
- Typecheck: npm run typecheck.
- Dependências novas: nenhuma prevista.
- Variáveis novas: nenhuma prevista.
- Persistência: configuração durável existente do Hub, sem DDL.
- Bootstrap: listener de computador precisa registrar-se novamente após atualização de protocolo.

## 11) Plano de implementação antes do código

1. Criar testes de estados, schemas e erros em apps/hub/src.
2. Adicionar tipos de protocolo em packages/protocol.
3. Implementar armazenamento versionado e migração segura no adapter de configuração do Hub.
4. Implementar register, lease, renew, revoke e fencing no ingress de voz.
5. Integrar services/voice/wake_listener.py ao lease e ao epoch.
6. Adicionar jarvis voice e /voice reutilizando o parser determinístico.
7. Adicionar UI de seleção, status, transferência e falha.
8. Criar SkillDescriptor e envelope OrchestratorRequest/Plan.
9. Adaptar command_list, RunnerInfo e ContextManifest ao contexto filtrado.
10. Implementar rota determinística de controle.
11. Implementar roteador híbrido, confirmação e execução no Runner explícito.
12. Adicionar auditoria, redaction, métricas e deduplicação.
13. Executar testes de concorrência, restart, failover, Runner offline e skill ausente.
14. Atualizar README, services/voice/README.md, docs/multi-runner.md e documentação de comandos.

### 11.1 Estado da implementação (2026-12-06)

As etapas 1–14 estão representadas no código e nos testes do Hub: lease/fencing, autorização,
failover restrito, comandos convergentes, seleção independente do Runner, orquestrador híbrido,
contexto de sessão/skills e integração do cliente Android foreground. O aceite manual de áudio no
computador e no telefone continua sendo uma etapa operacional: os testes automatizados usam clientes
falsos e não substituem microfone, permissão, rede e saída de áudio reais.

## 12) DoR / DoD

### DoR

- spec em ready_for_review;
- breakdown aprovado;
- contratos, dados, erros e invariantes fechados;
- fluxo e pelo menos cinco bordas;
- Gherkin e verificação executável;
- ambiente e persistência revisados;
- plano em passos pequenos;
- aprovação explícita desta spec antes de código.

### DoD

- typecheck, lint aplicável e suíte verdes;
- concorrência e restart passando;
- listener antigo rejeitado por fencing;
- failover somente entre autorizados;
- CLI, /voice e UI convergentes;
- orquestrador com contexto, skill, permissão e auditoria;
- nenhum segredo ou áudio em logs;
- documentação atualizada;
- evidências registradas;
- revisão adversarial sem lacunas críticas;
- aceite manual no computador antes da etapa Android.
