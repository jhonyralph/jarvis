---
feature_id: VOZ-02-voz-no-hub
tldr: "Um único gateway de voz no Hub, com wake local, cliente Android foreground-only, Realtime opcional, fallback local e destino explícito no Runner selecionado."
title: "Ingresso de voz único no Hub"
owner: "Jonathan / Codex"
status: approved
risk_level: high
stack: node + python
services_affected: [hub, voice-services, scripts]
dependencies: [VOZ-00-voz-efetiva, voice-progressive-disclosure]
schema_required: false
schema_dependencies: []
links:
  roadmap: "Decisão arquitetural do dono em 2026-12-05; recorte local da VOZ-01"
  design: "Hub como gateway único; Android com wake somente no app aberto; Runners headless"
  adr: "N/A — decisões desta fatia ficam nas seções 0, 2 e 5"
approval_evidence: "Na decisão original de 2026-12-05, o dono confirmou o Hub como único ingresso backend, Android manual, Runners sem microfone e Runner selecionado como destino; em 2026-12-06, a restrição de Android manual foi revisada para foreground-only com o app aberto."
revision_note: "Em 2026-12-06, o dono esclareceu que o Android deve detectar Jarvis e permitir voz quando o app estiver aberto; a implementação corrente usa o wake nativo apenas como gatilho e entrega a conversa ao GPT Live nativo por ticket do Hub, mantendo Hub como gateway, sem API key no APK e sem wake em segundo plano."
---

# Executable spec

## 0) Meta

O Jarvis deve ter uma única porta de voz sempre ativa e um único gateway de voz: o Hub. O wake word e
a verificação inicial continuam locais em cada superfície autorizada; uma sessão Realtime na nuvem só
é aberta depois de um wake aceito e apenas quando há configuração válida no Hub. Sem chave ou sem rede,
o fluxo cai para o caminho local do Hub com uma razão observável. A tarefa é enviada somente ao Runner
selecionado no Hub; não existe fallback silencioso para outro Runner.

Com o app Android aberto, o APK pode detectar localmente o gatilho **Jarvis**. Depois do wake, o WebView
pede um ticket de uso único ao Hub e inicia o GPT Live nativo; `JarvisLive` passa a ser dono do microfone
e do WebRTC da conversa. O APK não recebe chave de API e não cai silenciosamente no gravador WebView;
o modo explícito **Ditado · preencher texto** continua sendo a exceção legada. Ao ser minimizado ou
bloqueado, o listener de wake para. Os Runners continuam headless e não capturam áudio.

## 1) Contexto e objetivo

### 1.1 Problema verificado

O repositório já tem um listener separado em `services/voice/wake_listener.py`, um STT local no Hub,
fila de TTS e autenticação por `wake-token`. O listener verifica a palavra localmente e, depois do
wake, tenta o OpenAI Realtime. O erro observado como “Realtime indisponível” ou “Failed to fetch”
pode ocorrer depois de o wake ter funcionado, principalmente quando não há `OPENAI_API_KEY`/
`JARVIS_OPENAI_API_KEY` ou quando a conexão falha.

O fluxo atual mistura falhas de wake, captura, Realtime, fallback, despacho e reprodução em estados
difíceis de distinguir. Além disso, o callback de ferramenta do caminho Realtime é orientado ao
Runner local, embora a política aprovada agora seja usar o Runner selecionado.

### 1.2 Objetivo

Entregar uma porta de voz única e previsível no Hub, sem aumentar o número de microfones ativos:

- um listener autorizado por Hub;
- wake local sem áudio de OpenAI antes da confirmação;
- Realtime opcional e sob demanda;
- fallback local determinístico;
- seleção explícita do Runner atual;
- resposta falada pela fila central do Hub;
- cliente Android opcional com wake somente no app aberto e conversa GPT Live encaminhada pelo Hub;
- diagnóstico por etapa e recuperação após falhas transitórias.

### 1.3 Relação com outras especificações

`VOZ-00` continua sendo a especificação geral de qualidade, latência, durabilidade e observabilidade
de voz. `VOZ-01` é o épico mais amplo de voz em qualquer lugar; wake Android em segundo plano e
múltiplos listeners continuam fora desta fatia. O Android com o app aberto é uma borda de
wake/captura que usa o mesmo lease e gateway do Hub, não um backend de voz paralelo.

## 2) Escopo

### 2.1 Incluído

1. Estados e erros por etapa do fluxo de voz.
2. Garantia de ingresso único no Hub.
3. Wake local e verificação pelo STT local existente.
4. Preflight de configuração do Realtime.
5. Fallback local sem chave ou sem conectividade.
6. Identidade de fluxo, sessão e Runner selecionado.
7. Erro explícito quando não há Runner selecionado ou ele está offline.
8. Preservação da fila de TTS e da janela de resposta do listener.
9. Recuperação do listener depois de reinício do Hub ou falha do microfone.
10. Documentação de instalação do listener sempre ativo no Hub e do cliente Android foreground-only.

### 2.2 Fora de escopo

- wake word no Android com o app fechado, minimizado ou tela bloqueada;
- sessão Realtime direta ou chave de API no APK;
- listener de microfone em qualquer Runner remoto;
- arbitragem entre vários listeners, líder por proximidade ou localização;
- sessão de nuvem ouvindo continuamente para detectar a palavra-chave;
- troca de provedor sem benchmark acústico local;
- mudanças no contrato de execução dos agentes do Runner;
- persistência de esquema ou migração de banco;
- promessa de que uma API paga é coberta automaticamente por um plano ChatGPT/Codex.

## 3) Fluxo principal

```text
Hub inicia
  -> supervisor inicia um voice-ingress separado
  -> listener obtém o token local e registra wake_hello
  -> VAD local + verificação STT local reconhecem "Jarvis"
  -> Hub cria flowId e captura uma fala
  -> sem chave/configuração: modo local
  -> com configuração: tenta Realtime sob demanda
  -> falha Realtime: registra motivo e tenta modo local
  -> Hub resolve o Runner selecionado
  -> Runner recebe a tarefa uma vez
  -> Hub entrega TTS pela fila central
  -> janela de resposta e continuação seguem as regras existentes
```

O listener não deve considerar o fluxo concluído ao apenas enviar um frame. O Hub precisa confirmar
o estágio aceito ou rejeitado, e uma repetição do mesmo `flowId` não pode executar a tarefa duas vezes.

## 4) Contratos

Os contratos abaixo são a forma pretendida para a lógica nova. Os nomes são parte da spec; eles não
devem ser tratados como símbolos já existentes antes da implementação.

### 4.1 Identidade e estados

```ts
type VoiceIngressSource = "hub-wake";
type VoiceMode = "local" | "realtime";
type VoiceFlowStage =
  | "wake_verify"
  | "capture"
  | "realtime_connect"
  | "local_fallback"
  | "dispatch"
  | "tts"
  | "done"
  | "error";

type VoiceFlowErrorCode =
  | "listener_unauthorized"
  | "listener_duplicate"
  | "microphone_silent"
  | "wake_rejected"
  | "stt_unavailable"
  | "realtime_not_configured"
  | "realtime_network"
  | "realtime_protocol"
  | "runner_not_selected"
  | "runner_offline"
  | "dispatch_rejected"
  | "tts_unavailable";

interface VoiceFlowContext {
  flowId: string;
  source: VoiceIngressSource;
  sessionId: string;
  runnerId?: string;
  stage: VoiceFlowStage;
  mode?: VoiceMode;
  recoverable: boolean;
  errorCode?: VoiceFlowErrorCode;
  startedAt: number;
  updatedAt: number;
}
```

Invariantes:

- `flowId`, `sessionId` e `runnerId`, quando presentes, são strings não vazias e limitadas;
- `source` nunca é aceito de um cliente Android ou de um Runner nesta fatia;
- `errorCode` não contém chave, token, áudio, prompt ou segredo;
- `flowId` é usado para deduplicar despacho;
- uma falha recuperável pode seguir para fallback, mas não pode mudar o Runner silenciosamente;
- o fallback local conserva o mesmo `runnerId` selecionado; ele troca o modo, não o destino.

### 4.2 Registro do listener

O registro local continua usando `wake_hello` com o token por boot. A implementação deve manter:

- `wakeToken` apenas no processo local e no arquivo protegido do Hub;
- rejeição de token ausente ou incorreto;
- no máximo um listener ativo para o ingresso `hub-wake`;
- `wake_state` capaz de informar `ok`, `silent`, `error` ou `offline`;
- reconexão após reinício do Hub sem reutilizar um token de boot anterior.

### 4.3 Destino de execução

```ts
type VoiceTargetPolicy = "selected_runner_only";

interface VoiceDispatchTarget {
  policy: VoiceTargetPolicy;
  runnerId: string;
  sessionId: string;
}
```

O `runnerId` deve vir da seleção corrente do Hub. Se não houver seleção válida, o fluxo termina com
`runner_not_selected`. Se a seleção desaparecer ou o Runner ficar offline antes do despacho, o Hub
termina com `runner_offline` ou `dispatch_rejected`; ele não executa localmente por conta própria.

### 4.4 Telemetria

Cada transição deve produzir um evento estruturado equivalente a:

```ts
interface VoiceFlowEvent {
  ev: "voice_flow";
  flowId: string;
  source: VoiceIngressSource;
  sessionId: string;
  runnerId?: string;
  stage: VoiceFlowStage;
  mode?: VoiceMode;
  reason?: string;
  errorCode?: VoiceFlowErrorCode;
  elapsedMs?: number;
}
```

`reason` é textual, curto e sem dados sensíveis. A ausência de uma chave deve aparecer como
`realtime_not_configured`, não como o conteúdo da variável de ambiente.

## 5) Regras de negócio

- **RN-02.1 — Um gateway:** apenas o Hub mantém o ingresso sempre ativo e o despacho de voz; o APK
  pode ser uma borda de wake/captura somente enquanto está aberto.
- **RN-02.2 — Wake local:** nenhum áudio é enviado ao Realtime antes de o wake local ser aceito.
- **RN-02.3 — Realtime opcional:** sem configuração válida, o fluxo não tenta abrir conexão cloud.
- **RN-02.4 — Fallback:** erro de conexão/protocolo do Realtime tenta o caminho local uma vez, com
  motivo observável.
- **RN-02.5 — Destino explícito:** a tarefa só vai para o Runner atualmente selecionado.
- **RN-02.6 — Sem fallback de máquina:** Runner ausente/offline não vira execução local silenciosa.
- **RN-02.7 — Idempotência:** repetir um frame de despacho para o mesmo `flowId` não duplica a tarefa.
- **RN-02.8 — Chave protegida:** Android, navegador e Runner não recebem a API key.
- **RN-02.9 — Fila central:** o listener do Hub não mantém uma segunda fila de TTS independente.
- **RN-02.10 — Estado honesto:** “aceito” significa que o Hub assumiu o fluxo; “enviado” significa
  que o destino confirmou o despacho; “falado” só significa reprodução confirmada pelo aparelho.
- **RN-02.11 — Reinício seguro:** queda do Hub encerra o lease do listener; a reconexão precisa
  registrar o novo estado antes de aceitar áudio.
- **RN-02.12 — Silêncio detectável:** microfone aberto sem amostras úteis vira `microphone_silent`,
  não um falso estado `ok`.

## 6) Casos de borda

1. Hub inicia sem `OPENAI_API_KEY` e sem `JARVIS_OPENAI_API_KEY`.
2. Chave existe, mas o endpoint Realtime está inacessível.
3. Realtime conecta e falha durante o retorno de ferramenta.
4. STT local está frio, indisponível ou encerra inesperadamente.
5. O microfone abre, mas entrega silêncio digital.
6. Dois processos locais tentam registrar `wake_hello` com o mesmo token.
7. O Hub reinicia e o listener tenta usar o token antigo.
8. O Runner selecionado fica offline entre a captura e o despacho.
9. A seleção muda enquanto um fluxo já está em andamento.
10. O mesmo despacho chega duas vezes por reconexão.
11. O TTS falha depois de a tarefa já ter sido aceita.
12. O usuário fala novamente enquanto a resposta do Hub está tocando.

## 7) Cenários Gherkin

### Cenário 1 — wake aceito no Hub

```gherkin
Dado que o Hub está saudável e o listener possui o token do boot atual
Quando o listener envia wake_hello e uma verificação local reconhece "Jarvis"
Então o Hub aceita um único ingresso
E registra um flowId com estágio wake_verify e depois capture
E nenhum áudio é enviado ao Realtime antes da captura
```

### Cenário 1A — wake no Android com o app aberto

```gherkin
Dado que o APK está autenticado, visível e configurado para "app aberto"
Quando o detector nativo reconhece "Jarvis"
Então o APK pausa o detector e pede um ticket Live de uso único ao Hub
E inicia o GPT Live nativo, que assume o microfone e o WebRTC da conversa
E o APK não expõe uma chave de API nem cai no gravador WebView legado
Quando o app é minimizado ou bloqueado
Então o detector nativo para e libera o microfone
```

### Cenário 2 — sem chave usa modo local

```gherkin
Dado que o wake foi aceito
E nenhuma chave OpenAI válida está configurada no Hub
Quando o usuário termina a fala
Então o Hub não tenta abrir o Realtime
E registra realtime_not_configured
E processa a fala pelo caminho local
```

### Cenário 3 — Realtime falha e há fallback

```gherkin
Dado que o wake foi aceito e o Realtime está configurado
Quando a conexão Realtime falha antes do despacho
Então o fluxo registra realtime_network ou realtime_protocol
E tenta o fallback local uma vez
E o usuário recebe um estado explicando o modo usado
```

### Cenário 4 — Runner selecionado recebe a tarefa

```gherkin
Dado que o Hub tem um Runner remoto selecionado e online
E o wake e a captura foram concluídos
Quando o Hub despacha a tarefa
Então o despacho usa exatamente o runnerId selecionado
E a sessão mantém o mesmo sessionId
E o listener do Hub recebe a resposta pela fila central
```

### Cenário 5 — nenhum Runner selecionado

```gherkin
Dado que o wake e a captura foram concluídos
E não há Runner selecionado no Hub
Quando o fluxo tenta despachar a tarefa
Então ele termina com runner_not_selected
E não executa a tarefa no Runner local automaticamente
E o erro fica visível para o usuário
```

### Cenário 6 — Runner offline

```gherkin
Dado que um Runner está selecionado
Mas ele fica offline antes do despacho
Quando o Hub tenta enviar a tarefa
Então o fluxo termina com runner_offline ou dispatch_rejected
E não envia a mesma tarefa para outro Runner
```

### Cenário 7 — listener duplicado

```gherkin
Dado que um listener autorizado já possui o lease hub-wake
Quando outro processo tenta registrar wake_hello
Então o segundo processo é rejeitado como listener_duplicate
E o primeiro continua sendo o único dono do microfone
```

### Cenário 8 — repetição não duplica execução

```gherkin
Dado que o Hub já aceitou o despacho de um flowId
Quando o mesmo frame chega novamente após uma reconexão
Então o Hub devolve o estado conhecido do fluxo
E não cria uma segunda execução no Runner
```

## 8) Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Hub não está fisicamente perto do usuário | Permitir o wake foreground do APK e encaminhar a captura ao Hub; não instalar wake em todos os Runners automaticamente. |
| Falsos positivos continuam no Hub | Instrumentar primeiro e comparar detectores depois; não considerar mover o listener uma correção acústica. |
| Driver de áudio trava o processo | Listener permanece processo separado e supervisionado. |
| Falha local parece falha Realtime | Estados e códigos por etapa, com fallback explícito. |
| Runner errado executa tarefa | `selected_runner_only`, sem fallback silencioso e com teste de seleção concorrente. |
| Repetição após reconexão duplica tarefa | `flowId` e deduplicação antes do despacho. |
| Realtime fica caro por escuta contínua | Conexão somente depois do wake; nenhum VAD cloud permanente. |
| Token local é exposto | Manter loopback + segredo por boot; não reutilizar o token para listener remoto. |

## 9) Plano de implementação em passos pequenos

1. Criar a lógica pura de estados, códigos, `flowId` e política `selected_runner_only` em um novo
   módulo do Hub; adicionar testes unitários para transições e deduplicação.
2. Instrumentar `wake_listener.py` com os estágios de captura, configuração Realtime, fallback e
   despacho; ampliar os testes Python existentes sem usar microfone real.
3. Integrar o Hub ao estado de ingresso único, lease e códigos de erro; ampliar
   `wake-auth.e2e.test.ts` para token inválido, listener duplicado e reconexão.
4. Alterar o caminho de despacho para usar o Runner selecionado e bloquear ausência/offline; cobrir
   o caminho remoto sem iniciar um Runner real.
5. Reutilizar a fila existente de `speechBridge.ts` e confirmar que não nasce uma fila paralela no
   listener; manter os testes de TTS, continuação e barge-in.
6. Atualizar `voice-flow-report.mjs` e seu teste para reconstruir um fluxo completo e cada falha.
7. Atualizar `services/voice/README.md`, `docs/multi-runner.md`, `docs/runner-install.md` e os
   scripts de wake para documentar que o listener é instalado no Hub.
8. Rodar typecheck, testes Hub, testes Python de voz e os cenários manuais de Windows: ausência de
   chave, rede bloqueada, microfone silencioso, reinício e Runner offline.

## 10) Verificação executável

| Verificação | Resultado exigido |
|---|---|
| TypeScript typecheck | Sem erro de tipos. |
| Testes de autenticação wake | Token atual aceita; ausente, incorreto e duplicado rejeitados. |
| Testes de estados de voz | Todas as transições válidas e erros fechados cobertos. |
| Testes Python Realtime/fallback | Sem chave não abre conexão; falha configurada cai para local. |
| Testes de fila/TTS | Uma fila; sem fala duplicada; janela de resposta preservada. |
| Teste de Runner selecionado | O `runnerId` selecionado é preservado; ausência/offline não redireciona. |
| Relatório de fluxo | Cada execução termina em `done` ou erro classificado. |
| Teste manual Windows | Hub reinicia, listener reconecta, microfone silencioso é visível e o usuário recebe estado. |
| Segurança | Nenhuma chave, token ou áudio sensível aparece em logs ou frames para clientes indevidos. |

## 11) Critério de pronto para implementação

Esta spec foi aprovada pelo dono em 2026-12-05. O código deve continuar sendo validado contra os
contratos e cenários acima; qualquer mudança de escopo exige atualizar esta spec antes de prosseguir.

O aceite final não será “o processo está online”. Deve demonstrar, com evidência, wake aceito,
captura, modo local ou Realtime, destino correto, resposta pela fila e comportamento explícito em
cada falha principal.
