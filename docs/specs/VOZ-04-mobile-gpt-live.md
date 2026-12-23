---
feature_id: VOZ-04-mobile-gpt-live
tldr: "Conversa GPT Live contínua no Android e iOS depois de iniciada pelo usuário."
title: "GPT Live no celular com áudio em segundo plano"
owner: "Jonathan / Codex"
status: approved
risk_level: high
stack: fullstack
services_affected: [hub, web, mobile, android, ios, docs]
dependencies: [VOZ-01-voz-em-qualquer-lugar, VOZ-02-voz-no-hub, VOZ-03-listener-ownership-and-orchestrator]
schema_required: false
schema_dependencies: []
links:
  roadmap: "VOZ-01 §7 — camada GPT Live/Realtime; decisão do dono neste turno: telefone bloqueado/segundo plano"
  design: "WebRTC direto para o áudio, Hub como sinalização/controle/ferramentas, host nativo de áudio por plataforma"
  adr: "N/A — decisão arquitetural registrada nesta especificação"
approval_evidence: "O dono escolheu conversação contínua com o Live iniciado, inclusive com o telefone bloqueado/em segundo plano; aprovou a arquitetura nativa, a quebra B0/F1/F2/F3/F4/F5 e aprovou explicitamente esta especificação executável antes do início do B0."
revision_note: "Esta especificação altera apenas o comportamento de GPT Live no celular. Ela não habilita wake word com a tela bloqueada, não transforma o telefone em listener permanente e não reescreve as garantias de lease de VOZ-01/02/03."
---

# Executable spec

## 0) Meta

O usuário toca em **Iniciar conversa em tempo real** enquanto o app está visível e passa a falar
naturalmente com o Jarvis, sem gravar um áudio, transcrever e enviar manualmente. Depois que a sessão
estiver ativa, bloquear a tela ou colocar o app em segundo plano não encerra o áudio por conta própria.
O usuário pode pausar, retomar ou encerrar pelo app e pelos controles nativos disponíveis na tela
bloqueada/notificação.

O áudio de mídia vai diretamente entre o aparelho e o OpenAI Realtime por WebRTC. O Hub continua
sendo a autoridade de autenticação, sinalização, contexto, seleção de sessão/Runner e execução das
ferramentas. O Hub não vira um retransmissor de PCM.

## 1) Contexto e objetivo

### 1.1 Problema verificado

O Hub já possui `apps/hub/web/realtime.js` e `apps/hub/src/realtime.ts`: o navegador cria uma oferta
WebRTC, o Hub negocia o SDP usando a chave que só existe no Hub e o data channel envia
`realtime_tool_call` para a conversa do Jarvis. A tela web já tem estados `connecting`, `active`,
`listening`, `thinking` e `off`.

No Android, porém, `toggleRealtimeVoice()` desvia para o gravador de uma fala quando detecta o
bridge nativo. O `JarvisWakeService` é um listener de **Hey Jarvis** foreground-only e é parado
quando a Activity fica oculta. No iOS não existe ainda um host nativo de áudio. Portanto o caminho
atual não entrega a conversa Live contínua no celular bloqueado e não oferece controles nativos
coerentes para pausar ou encerrar.

### 1.2 Objetivo (Definition of Value)

- iniciar o Live por ação explícita enquanto o app está em primeiro plano;
- manter captura e reprodução da sessão ativa quando o aparelho for bloqueado ou o app for para o
  segundo plano, respeitando as regras do Android/iOS;
- deixar a mídia no caminho direto aparelho ↔ OpenAI, reduzindo latência e não expondo áudio ao Hub;
- manter o Hub no caminho de controle: sessão, Runner, ferramentas, autorização e observabilidade;
- oferecer estados honestos e controles de **pausar**, **retomar** e **parar**;
- reconectar de forma limitada sem duplicar uma ação já aceita;
- preservar a conversa push-to-talk e o wake foreground como caminhos separados quando o Live estiver
  desligado.

### 1.3 Fora de escopo

- ouvir “Hey Jarvis” com o app fechado, minimizado ou a tela bloqueada;
- iniciar uma sessão Live a partir da tela bloqueada ou após force-stop/encerramento pelo sistema;
- manter duas sessões Live simultâneas do mesmo proprietário em aparelhos diferentes;
- handoff automático de uma sessão Live entre Android, iOS e computador;
- retransmitir o áudio PCM pelo Hub, por um Runner ou por outro dispositivo;
- enviar `OPENAI_API_KEY` ou outro segredo de longa duração ao aparelho;
- alterar wake word, detector OpenWakeWord, eleição de listener ou lease de VOZ-01/02/03;
- prometer continuidade depois que o usuário força o encerramento do app, revoga a permissão,
  perde a conta ou o sistema mata o processo;
- construir uma chamada telefônica multiusuário ou transformar o Live em saída de TTS da fila global.

## 2) Dual-source planning

### 2.1 Roadmap (compass)

O item de roadmap é a camada GPT Live/Realtime já prevista em `VOZ-01 §7`, agora detalhada para o
telefone após a decisão do dono neste turno:

1. Android e Apple são as próximas superfícies depois do Hub/computador.
2. O Live iniciado visível continua em segundo plano/bloqueado.
3. A conversa é contínua; o usuário controla pausa, retomada e encerramento.

### 2.2 Detailed references (map)

- `docs/specs/VOZ-01-voz-em-qualquer-lugar.md` §§1, 3, 4, 7 e 9: voice, fila, listener e a
  separação entre GPT Live e wake word.
- `docs/specs/VOZ-02-voz-no-hub.md` §§0, 3, 4, 5 e 7: Hub como gateway de controle, destino do
  Runner e ausência de chave no cliente.
- `docs/specs/VOZ-03-listener-ownership-and-orchestrator.md` §§3, 4 e 5: lease do listener não é
  seleção de Runner nem autorização automática do Live.
- `apps/hub/web/realtime.js`: contrato WebRTC/data channel já usado pelo navegador.
- `apps/hub/src/realtime.ts` e `apps/hub/src/index.ts`: negociação SDP, client secret,
  `realtime_tool_call`, `conversation_reply` e checagens de proprietário.
- `apps/hub/web/app.js`: integração da UI, pausa do wake e o caminho Android que pede o ticket e
  inicia o GPT Live nativo sem cair no gravador legado.
- `mobile/apply-android-native.mjs` e `mobile/plugins/jarvis-wake/`: foreground service Android
  existente e bridge Capacitor atual.
- `mobile/README.md`, `mobile/BUILD.md` e `docs/mobile.md`: Capacitor, build Apple somente no Mac,
  permissões e capacidades nativas já reconhecidas.
- Documentação oficial consultada: [Voice agents com WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc),
  [restrições de foreground service no Android](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start)
  e [AVAudioSession PlayAndRecord](https://developer.apple.com/documentation/avfaudio/avaudiosession/category-swift.struct/playandrecord).

### 2.3 Gap scan

| Lacuna | Estado verificado | Delta desta spec |
|---|---|---|
| Live no navegador | WebRTC + Hub SDP funcionam no cliente web | Reutilizar o contrato sem quebrar desktop/PWA |
| Live no Android | `app.js` já pede ticket e chama `JarvisLive` após o wake | Validar fisicamente o APK e os estados de erro no aparelho |
| Áudio bloqueado Android | wake service atual para ao ocultar a Activity | Host nativo mantém serviço foreground enquanto Live estiver ativo |
| Live no iOS | Não há plugin de áudio Live | Plugin iOS com `AVAudioSession` e ciclo de interrupção |
| Controle nativo | Notificação do wake só tem “Parar” | Pause/resume/stop vinculados à sessão Live |
| Controle em segundo plano | WebSocket e tool call dependem do WebView | Ticket curto e socket de controle nativo para o Live |
| Segurança | Hub já conhece owner e Runner; tokens são por conexão | Ticket de Live de uso único, sem API key no aparelho |
| Persistência | Sessões Realtime são efêmeras | Nenhuma migração; restart do Hub encerra Live ativo |
| Validação física | Não há Android/iPhone conectado no ambiente atual | Matriz real de aparelhos é critério de aceite |

### 2.4 Delta

O Live móvel será uma sessão efêmera distinta do listener de wake:

```text
botão visível
  -> WebView autenticada pede ticket ao Hub
  -> plugin nativo abre controle + WebRTC
  -> Hub negocia SDP com OpenAI
  -> áudio: aparelho <—— WebRTC ——> OpenAI
  -> ferramentas: data channel -> Hub -> Runner selecionado -> Hub -> data channel
  -> bloqueio/segundo plano mantém a sessão nativa
  -> pausa/retoma/parada alteram o estado pelo mesmo controlador
```

O ticket e o socket nativo existem porque uma página WebView não deve ser a única dona do controle
quando a Activity fica oculta. O áudio continua fora do Hub; o socket nativo transporta somente
sinalização, estado e chamadas de ferramenta.

## 3) Rules and invariants (SYSTEM LAWS)

### 3.1 Segurança e privacidade

- **RN-04.1:** iniciar Live exige uma conexão normal autenticada, acesso do proprietário à
  `sessionId`/`runnerId` e uma ação visível do usuário. O Hub rejeita início anônimo ou iniciado
  apenas por evento de lifecycle.
- **RN-04.2:** o Hub é o único processo que lê `OPENAI_API_KEY`. O APK/IPA recebe SDP, estado e um
  ticket de curta duração; nunca recebe a chave longa.
- **RN-04.3:** o ticket é limitado ao proprietário, `deviceId`, `liveSessionId`, sessão e Runner;
  expira rapidamente, é de uso único para o socket nativo e não aparece em logs, diagnósticos ou
  frames de outros clientes. O `resumeToken` só vale enquanto o registro efêmero existir e é aceito
  apenas no socket nativo da mesma sessão.
- **RN-04.4:** logs e diagnósticos não contêm áudio, base64, token, SDP completo, conteúdo do pedido,
  transcript ou segredo. IDs são truncados conforme os limites dos contratos.
- **RN-04.5:** sem permissão de microfone, sem áudio nativo ou sem sessão WebRTC válida, o estado é
  `error`; o app não finge `active` e não cai silenciosamente para uma gravação de uma fala.

### 3.2 Exclusividade e destino

- **RN-04.6:** um proprietário tem no máximo uma sessão Live móvel ativa. Um segundo aparelho recebe
  `live_already_active`; não há mistura de microfones ou alto-falantes.
- **RN-04.7:** Live não adquire nem substitui o lease do wake listener. Se o Android estiver com
  wake ativo, o wake é pausado e só pode ser restaurado depois de `stop`, se o app estiver visível
  e o lease ainda for válido.
- **RN-04.8:** `sessionId` e `runnerId` são fixados ao abrir a sessão. Uma reconexão não muda o
  destino e uma troca de Runner não reencaminha o pedido já aceito.
- **RN-04.9:** a ferramenta `jarvis_request` continua sendo executada pelo Hub. O resultado é
  devolvido ao mesmo Live; `speak:false` impede uma segunda fala TTS do Hub para o mesmo turno.
- **RN-04.10:** enquanto o Live tiver foco de áudio, a fila de TTS não entrega fala concorrente ao
  mesmo aparelho. Itens que não puderem tocar sem sobreposição permanecem pendentes conforme a
  política de fila; `stop`/`pause` liberam o foco conforme o estado definido.

### 3.3 Lifecycle e controles

- **RN-04.11:** Android só inicia o foreground service de microfone durante a ação visível; depois
  de `active`, o serviço pode permanecer com a tela bloqueada.
- **RN-04.12:** iOS configura uma `AVAudioSession` de reprodução/captura e o modo de áudio de fundo
  somente enquanto o Live está ativo; interrupções de chamada, rota ou sistema geram estado
  `paused`/`reconnecting`, nunca sucesso silencioso.
- **RN-04.13:** `pause` desliga a captura local e mantém a sessão controlável; `resume` só reabre o
  microfone após a permissão e a rota de áudio estarem disponíveis; `stop` fecha WebRTC, socket,
  foco de áudio e serviço/áudio de fundo.
- **RN-04.14:** botão do app, notificação Android e controles de bloqueio iOS chamam a mesma máquina
  de estados. O último comando válido vence; comandos repetidos são idempotentes.
- **RN-04.15:** um app force-stopped, processo morto pelo sistema, permissão revogada ou Hub
  reiniciado não é reanimado automaticamente. O usuário precisa iniciar de novo em primeiro plano.

### 3.4 Rede e latência

- **RN-04.16:** queda transitória usa no máximo cinco tentativas de reconexão com backoff limitado;
  depois disso o Live termina em `error` ou `paused` explícito e libera o microfone.
- **RN-04.17:** uma chamada de ferramenta tem `requestId` estável. O Hub deduplica
  `liveSessionId + requestId` e uma reconexão pode pedir o resultado conhecido sem duplicar a
  execução no Runner.
- **RN-04.18:** a mídia não passa pelo Hub. O Hub mede conexão, sinalização, ferramenta e estado,
  mas nunca registra ou retransmite os frames de áudio.
- **RN-04.19:** metas de produto a medir, não resultados já comprovados: início visível → `active`
  em até 5 s em rede saudável; primeira fala de áudio em até 1,5 s após VAD quando não houver
  ferramenta; sinalização que exceder 15 s falha de modo visível. Ferramenta inclui a latência do
  Runner separadamente.

## 4) Contracts (APIs / events / DB / tools)

### 4.1 Contrato do Hub WebSocket

O socket normal autenticado da WebView continua existindo. Os frames abaixo são novos e não devem
ser confundidos com `wake_hello`/`voice_lease_*`.

```ts
type LivePlatform = "android" | "ios";
type LiveState = "starting" | "active" | "paused" | "reconnecting" | "stopping" | "stopped" | "error";
type LiveErrorCode =
  | "live_disabled"
  | "live_owner_required"
  | "live_session_forbidden"
  | "live_runner_unavailable"
  | "live_already_active"
  | "live_ticket_expired"
  | "live_ticket_used"
  | "live_resume_invalid"
  | "live_invalid_offer"
  | "live_realtime_unavailable"
  | "live_native_unavailable"
  | "live_permission_required"
  | "live_network"
  | "live_interrupted"
  | "live_invalid_command";

interface LiveOpenFrame {
  t: "live_open";
  requestId: string;       // 6..64, [A-Za-z0-9_-]
  deviceId: string;        // 1..160, [A-Za-z0-9_.:-]
  platform: LivePlatform;
  sessionId: string;       // 1..200
  runnerId: string;        // 1..160
  appVersion?: string;     // versão instalada; abaixo de 0.72.0 ou ausente → Live sem ferramentas tipadas
}

interface LiveOpenedFrame {
  t: "live_opened";
  requestId: string;
  liveSessionId: string;
  ticket: string;          // opaque; never logged
  resumeToken: string;     // opaque, efêmero; permite no máximo cinco retomadas desta sessão
  ticketExpiresAt: number;
  sessionId: string;
  runnerId: string;
}

interface LiveNativeAuthFrame { t: "live_auth"; ticket: string; }
interface LiveNativeResumeFrame { t: "live_resume"; liveSessionId: string; resumeToken: string; }
interface LiveOfferFrame {
  t: "live_offer";
  liveSessionId: string;
  sdp: string;             // non-empty, <= 128 KiB
}
interface LiveToolCallFrame {
  t: "live_tool_call";
  liveSessionId: string;
  requestId: string;
  callId: string;
  text: string;            // non-empty, <= 20,000 chars
}
interface LiveControlFrame {
  t: "live_control";
  liveSessionId: string;
  command: "pause" | "resume" | "stop";
}
```

Respostas/eventos:

- `live_opened` ou `{t:"live_error", requestId, code, message}` no socket normal;
- `live_auth_ok` ou `live_error` no socket nativo;
- `live_answer` com `liveSessionId`, `sdp` e voz, ou `live_answer_error` com código;
- `{t:"live_state", liveSessionId, state, reason?}` para o socket normal e o nativo;
- `{t:"live_reply", liveSessionId, requestId, callId, text, error}` para devolver a ferramenta;
- `{t:"live_control_ack", liveSessionId, command, state}` para comandos idempotentes.
- `{t:"live_status", liveSessionId?, state, sessionId?, runnerId?, platform?}` no socket normal para
  reanexar a WebView depois de uma reconexão;
- `live_resume` autentica uma nova conexão nativa com o `resumeToken` efêmero. O Hub mantém a sessão
  em `reconnecting` por até 35 s; sem retomada, encerra-a de forma explícita.

O socket nativo autorizado pode enviar somente `live_auth`/`live_resume`, `live_offer`, `live_tool_call`,
`live_control` e o heartbeat de Live. Qualquer outro frame é rejeitado como
`live_invalid_command`. `live_offer` passa pelo mesmo `createRealtimeCall` do Hub e retorna SDP,
mas o Hub marca a conexão como Live para não exigir o handshake de browser novamente.

### 4.2 Contrato do plugin Capacitor

O plugin local se chamará `JarvisLive`. A implementação web retorna `supported:false`.

```ts
interface LiveStatus {
  supported: boolean;
  state: LiveState;
  platform: LivePlatform | "web";
  liveSessionId?: string;
  sessionId?: string;
  runnerId?: string;
  errorCode?: LiveErrorCode;
}

interface LiveStartOptions {
  hubUrl: string;              // origin http(s), normalizado pelo plugin
  liveSessionId: string;
  ticket: string;              // usado uma vez e apagado após autenticar
  resumeToken: string;         // credencial efêmera para reconexão limitada
  sessionId: string;
  runnerId: string;
}

interface JarvisLivePlugin {
  isSupported(): Promise<{ supported: boolean; reason?: string }>;
  status(): Promise<LiveStatus>;
  start(options: LiveStartOptions): Promise<LiveStatus>;
  pause(): Promise<LiveStatus>;
  resume(): Promise<LiveStatus>;
  stop(): Promise<LiveStatus>;
  addListener("state", listener: (status: LiveStatus) => void): Promise<{ remove(): Promise<void> }>;
}
```

`start` somente aceita chamada originada com a Activity/app ativo. Depois de negociar WebRTC, o
plugin configura o host de áudio nativo, publica `active` e mantém o socket de controle enquanto o
processo estiver vivo. A implementação Android usa foreground service com ações de notificação. A
implementação iOS usa `AVAudioSession`/áudio de fundo e controles de mídia apropriados. Nenhum
listener do plugin expõe PCM ou texto para a UI.

### 4.3 Transporte Realtime

- O aparelho cria a oferta WebRTC usando a implementação nativa da plataforma.
- O Hub envia a oferta ao endpoint Realtime usando sua chave de servidor e devolve somente o SDP
  de resposta ao aparelho.
- O áudio de entrada e saída segue o peer WebRTC entre o aparelho e o OpenAI Realtime.
- O data channel nativo recebe eventos de VAD, estado, áudio e argumentos da ferramenta; somente o
  argumento validado de `jarvis_request` sai pelo `live_tool_call`.
- O texto de `live_reply` volta pelo data channel como `function_call_output`, seguido de
  `response.create`, preservando o comportamento já testado em `apps/hub/web/realtime.js`.
- Se a negociação direta não for possível, o Live termina com erro explícito. O fluxo não deve
  converter uma conversa contínua em uma captura única sem o usuário escolher isso.

### 4.4 Banco e configuração

Não há DDL nem migração. `LiveSessionRecord` é estado efêmero em memória do Hub; o desligamento do
Hub invalida tickets e marca sessões como encerradas. A configuração global existente do Realtime
(`JARVIS_REALTIME_MODEL`, `JARVIS_REALTIME_VOICE`, `OPENAI_API_KEY`/
`JARVIS_OPENAI_API_KEY`) continua sendo lida somente no Hub.

## 5) Data models

### 5.1 Estado no Hub

```ts
interface LiveSessionRecord {
  schemaVersion: 1;
  liveSessionId: string;
  ownerId: string;
  deviceId: string;
  platform: LivePlatform;
  sessionId: string;
  runnerId: string;
  state: LiveState;
  openedAt: number;
  lastSeenAt: number;
  ticketExpiresAt: number;
  ticketUsed: boolean;
  resumeToken: string;      // somente controle efêmero; nunca sai em logs/estado visual
  audioFocus: boolean;
}
```

Invariantes: IDs não vazios e limitados; `ownerId` deriva do principal autenticado; `ticketUsed`
fica verdadeiro antes de `live_auth_ok`; somente um registro `starting|active|paused|reconnecting`
por owner; `audioFocus` só é verdadeiro para um estado que ainda possui controle válido.

### 5.2 Estado no cliente

`LiveStatus` é a única fonte de verdade visual. `connecting` não é um estado persistido e só pode
ser exibido enquanto `start` aguarda resposta. `error` sempre contém `errorCode` quando a origem é
conhecida; o texto humano pode ser localizado pela WebView sem registrar o detalhe bruto do sistema.

## 6) Flow (semi-executable pseudo-code)

### 6.1 Caminho feliz

1. Usuário toca o botão Live com o app visível. A WebView verifica conexão autenticada, plataforma,
   permissão local e `realtimeConfigured` observado pelo Hub.
2. WebView envia `live_open` com `requestId`, device, plataforma, sessão e Runner atuais.
3. Hub valida owner, acesso à sessão, Runner online, flag de Live e ausência de outra sessão do
   proprietário. Cria registro `starting`, ticket curto de uso único e credencial efêmera de retomada.
4. WebView entrega `LiveStartOptions` ao `JarvisLive`. O plugin pausa o wake Android, se houver,
   abre seu socket nativo e envia `live_auth`; depois de uma queda, usa `live_resume` no mesmo
   `liveSessionId`/`resumeToken` por no máximo cinco tentativas.
5. Plugin configura áudio nativo, cria peer/data channel, envia `live_offer` e aguarda `live_answer`.
6. Hub negocia com OpenAI, marca o Live como `active` somente após aceitar a oferta e manda a
   resposta. O plugin emite `active` e a UI mostra “Live ativo — fale naturalmente”.
7. VAD/Realtime recebe fala sem gravação manual. Ao pedir ação, o plugin envia `live_tool_call`;
   Hub chama `conversationRequest` com sessão/Runner fixos e responde com `live_reply`.
8. O usuário bloqueia o telefone. O host nativo mantém áudio, conexão, foco e controles conforme a
   plataforma; a WebView não precisa permanecer visível para continuar o áudio.
9. Usuário usa pausa, retomada ou parada no app/notificação/lock screen. Todos os caminhos convergem
   para `live_control`/máquina nativa e para o mesmo `LiveSessionRecord`.

### 6.2 Edge cases

1. **Hub desconectado antes do ticket:** nenhum plugin inicia; a UI informa “Hub desconectado”.
2. **Ticket expirado ou reutilizado:** Hub responde `live_ticket_expired`/`live_ticket_used`; o
   microfone é liberado e nenhum peer é mantido.
3. **Outro Live ativo:** `live_already_active`; o aparelho atual não captura e não derruba o outro.
4. **Runner offline depois de abrir:** a sessão pode permanecer audível, mas uma ferramenta termina
   com `live_runner_unavailable` sem enviar para Runner alternativo.
5. **Permissão negada:** `start` falha em `live_permission_required`; notificação e WebView mostram
   como corrigir, sem loop de prompts.
6. **SDP inválido/Realtime sem chave:** `live_invalid_offer`/`live_realtime_unavailable`; serviço,
   AVAudioSession e socket são encerrados.
7. **Bloqueio imediatamente após o toque:** o início só é aceito se o native host confirmar o
   foreground start; caso contrário volta a `stopped` sem abrir microfone oculto.
8. **Chamada telefônica/Bluetooth/áudio de outro app:** o sistema emite interrupção; o Live fica
   `paused` ou `reconnecting`, libera/recupera rota sem afirmar que ouviu a fala perdida.
9. **Queda de rede durante tool call:** o mesmo `requestId` permanece deduplicado no Hub; a sessão
   pode ser retomada com backoff limitado sem criar uma segunda execução.
10. **Comando stop repetido ou vindo de dois controles:** o primeiro fecha recursos; os demais
    retornam `stopped` sem erro destrutivo.
11. **Hub reiniciado:** tickets e registros são invalidados; o aparelho não reconecta uma sessão
    antiga automaticamente e pede novo início visível.
12. **Processo force-stopped:** a sessão termina; não há mecanismo de wake ou serviço que tente
    ressuscitar o processo.

## 7) Acceptance criteria (Gherkin)

### Cenário 1 — iniciar uma conversa natural no Android

```gherkin
Dado que o Android está autenticado, visível, com microfone permitido e o Hub tem Realtime configurado
Quando o usuário toca em "Iniciar conversa em tempo real"
Então o Hub cria um ticket para a sessão e Runner atuais
E o plugin nativo abre WebRTC e publica "active"
E o usuário pode falar sem gravar ou enviar uma transcrição manual
```

### Cenário 2 — continuar com a tela bloqueada

```gherkin
Dado que uma sessão Live está active
Quando o usuário bloqueia o Android ou coloca o app em segundo plano
Então o host nativo mantém a sessão de áudio enquanto o processo não for encerrado pelo sistema
E a notificação mostra que o Jarvis está em Live
E nenhum novo wake word é habilitado por causa desse comportamento
```

### Cenário 3 — pausa e retomada pela notificação

```gherkin
Dado que o Live está active e o telefone está bloqueado
Quando o usuário toca em "Pausar"
Então a captura do microfone para
E o estado observado vira paused
Quando o usuário toca em "Retomar"
Então a permissão e a rota são verificadas novamente
E a captura volta sem criar uma segunda sessão Live
```

### Cenário 4 — parada completa

```gherkin
Dado que o Live está active ou paused
Quando o usuário toca em "Parar"
Então o peer WebRTC, o socket de controle, o foco de áudio e o serviço nativo são encerrados
E a UI mostra stopped
E o wake foreground só é restaurado se o app estiver visível e o lease continuar válido
```

### Cenário 5 — iOS com áudio em segundo plano

```gherkin
Dado que o iPhone iniciou o Live por uma ação visível e a permissão de microfone foi concedida
Quando o usuário bloqueia a tela
Então AVAudioSession permanece configurada para reprodução/captura de fundo
E o Live continua audível enquanto o sistema mantiver o processo
E uma interrupção de chamada produz paused ou reconnecting visível
```

### Cenário 6 — nenhum segredo no cliente

```gherkin
Dado que o Hub possui OPENAI_API_KEY
Quando o Android ou iOS abre um Live
Então o aparelho recebe ticket e SDP, mas nunca recebe OPENAI_API_KEY
E diagnósticos não contêm ticket, SDP completo, áudio ou transcript
```

### Cenário 7 — ferramenta chega ao Runner selecionado

```gherkin
Dado que o Live está vinculado à sessão S e ao Runner R
Quando o modelo solicita jarvis_request com requestId Q
Então o Hub executa o pedido no contexto de S e R
E devolve live_reply pelo mesmo Live
E uma repetição de Q não executa a ação duas vezes
```

### Cenário 8 — duas superfícies não capturam simultaneamente

```gherkin
Dado que o proprietário já possui um Live active no Android
Quando o iPhone tenta abrir outro Live
Então o Hub responde live_already_active
E o iPhone não abre o microfone
E o Android permanece sem interrupção
```

### 7.1 Executable verification

| Critério | Comando/check | Resultado esperado |
|---|---|---|
| Contratos TypeScript | `npm run typecheck` | Sem erros de tipo |
| Suíte do repositório | `npm test` | Zero falhas; total registrado |
| Testes mobile existentes | `npm --prefix mobile run test:context` | Zero falhas |
| Estados Live | testes unitários de Hub/plugin | Transições, idempotência e erros fechados cobertos |
| Integração de controle | teste Hub com cliente nativo falso | ticket, auth, oferta, tool call, reply e stop corretos |
| UI | `npm run test:ui:personal` | botão/estados desktop preservados; mobile usa bridge nativo |
| Android | `npm --prefix mobile run android:release` | build Gradle verde; permissões/serviço presentes |
| Android físico | aparelho Android 12+ e Android 14+ | início visível, bloqueio, pause/resume/stop, rota e reconexão |
| Apple | `npm run build:apple -- --archive` em macOS/Xcode | archive aceito com áudio de fundo e privacy manifest |
| iOS físico | iPhone com tela bloqueada e chamada/interrupção | continuidade, pausa, retomada e parada observáveis |
| Segurança | inspeção de frames/logs | nenhum segredo, PCM, SDP completo ou transcript em log |
| Whitespace | `git diff --check` | Sem erro |

## 8) Test plan

### 8.1 Unit

- `LiveSessionController`: autorização, limite de um Live por owner, ticket one-shot, expiração,
  estados, foco e idempotência de comandos.
- Parser/validador dos frames `live_*`: limites, enums fechados, rejeição de campo inesperado e
  ausência de segredo em eventos de log.
- Plugin web: `supported:false`, status seguro e métodos que não fingem iniciar áudio.
- Máquina de estado nativa (onde for extraível): start, pause, resume, stop, interruption,
  reconnect e stop repetido.

### 8.2 Integration

- Hub com cliente normal autenticado abre ticket e cliente nativo falso conclui `live_auth`/SDP.
- `live_tool_call` chega ao `conversationRequest` com a sessão/Runner preservados.
- resposta duplicada ou retry do mesmo `requestId` devolve resultado conhecido.
- segundo device é rejeitado sem fechar o primeiro.
- restart do Hub invalida a sessão sem reanimá-la.

### 8.3 UI / E2E

- desktop/PWA continua usando `createJarvisRealtime` sem plugin nativo;
- Android/iOS com bridge falso exibem `connecting`, `active`, `paused`, `reconnecting`, `error` e
  `stopped` sem permitir dois cliques concorrentes;
- wake foreground pausa durante Live e só volta nas condições de lease/visibilidade;
- ditado explícito continua sendo ditado e não é confundido com Live.

### 8.4 Physical matrix

- Android 12+ com tela bloqueada, Android 14+ com restrições de foreground service, fone Bluetooth,
  alto-falante interno, perda/retorno de Wi-Fi e troca para dados móveis.
- iOS 15+ em aparelho real, tela bloqueada, AirPods/Bluetooth, chamada recebida, Siri/áudio de
  outro app, mudança de rota e processo encerrado.
- Em cada aparelho: iniciar visível, falar pelo menos dois turnos, usar ferramenta real segura,
  pausar, retomar, parar, reabrir e confirmar que o microfone foi liberado.

## 9) Observability

Eventos estruturados no Hub e no diagnóstico nativo: `live_open_requested`, `live_ticket_issued`,
`live_native_authenticated`, `live_offer_received`, `live_active`, `live_paused`,
`live_resumed`, `live_reconnecting`, `live_tool_call_started`, `live_tool_call_replied`,
`live_stopped` e `live_error`.

Cada evento pode carregar somente `liveSessionId` truncado, owner/device/runner IDs já permitidos,
plataforma, estado, código de erro, tentativa e duração. Medir `start_to_active_ms`,
`speech_to_first_audio_ms`, `tool_roundtrip_ms`, reconexões, encerramentos por interrupção e
`microphone_release_ms`. Não medir conteúdo de áudio/transcript no log. O relatório de suporte deve
ser text-only e limitado como o diagnóstico atual do wake.

## 10) Risk, rollback, feature flag

### Riscos principais

- APIs nativas de áudio/WebRTC divergem entre versões de Android/iOS e fabricantes;
- Android pode restringir um serviço de microfone iniciado fora de uma ação visível;
- iOS pode interromper áudio por chamada, rota ou decisão do sistema;
- uma reconexão mal idempotente pode duplicar uma ferramenta destrutiva;
- WebRTC nativo aumenta tamanho, dependências e esforço de build Apple;
- um Hub antigo pode não conhecer os frames `live_*`.

### Rollback

- `JARVIS_MOBILE_LIVE=0` faz o Hub rejeitar `live_open` com `live_disabled`; a UI esconde o botão
  nativo Live e preserva o caminho de ditado/wake já existente.
- Desabilitar a flag não encerra uma ação destrutiva: sessões novas são bloqueadas e uma sessão
  existente recebe stop controlado; o plugin sempre libera o microfone ao perder o controle.
- O rollback não altera o contrato do wake nem remove arquivos de configuração já existentes.

### Feature flag e compatibilidade

O Hub usa a flag acima somente como kill switch. A UI também exige `JarvisLive.isSupported()` e o
Hub anuncia a capacidade do cliente. APK/IPA antigos que não conhecem `live_*` continuam no caminho
antigo; o servidor nunca envia uma ordem nativa obrigatória a um cliente sem a capacidade.

### 10.1 Environment and bootstrap

- **Affected stack:** fullstack (TypeScript/Java/Kotlin/Swift, sem Python novo).
- **Canonical test command:** `npm run check` e os comandos mobile/Apple da tabela §7.1.
- **New dependency:** biblioteca WebRTC nativa compatível com Android e iOS; versão exata deve ser
  fixada no pacote/plugin depois de verificar o toolchain Capacitor 8. Não reutilizar uma dependência
  Python nem presumir que o WebView substitui o host nativo.
- **New environment variable:** `JARVIS_MOBILE_LIVE=0|1`; documentar em `docs/mobile.md` e no
  exemplo de ambiente do Hub se houver um arquivo correspondente.
- **Mac/Xcode:** obrigatório para compilar, arquivar e testar o caminho iOS; esta máquina Windows
  só pode validar contratos, TypeScript e o build Android.

## 11) Implementation plan (BEFORE CODING)

### B0 — contrato e controle comum

1. Criar os testes da máquina de estados em `apps/hub/src/liveSession.test.ts`; cobrir ticket,
   owner, um Live, stop e retry antes da implementação.
2. Implementar `apps/hub/src/liveSession.ts` com tipos fechados, ticket one-shot, deduplicação e
   eventos sem conteúdo sensível.
3. Integrar os frames `live_*` em `apps/hub/src/index.ts` e seus testes de integração; manter os
   frames `realtime_*` do navegador sem regressão.

### F1 — Android Live visível

4. Criar `mobile/plugins/jarvis-live/definitions.ts` e `mobile/plugins/jarvis-live/web.ts` com o
   contrato Capacitor e o fallback web; testar `supported:false`.
5. Registrar o plugin em `mobile/plugins/jarvis-live/index.ts` e em `mobile/package.json`; fazer a
   WebView pedir ticket e entregar `LiveStartOptions` sem guardar segredo de OpenAI.
6. Adicionar o peer/data channel nativo e o host de áudio Android no transform controlado por
   `mobile/apply-android-native.mjs`; cobrir permissão, foreground start e release do microfone.
7. Alterar `apps/hub/web/app.js` e `apps/hub/web/conversation.js` para usar o plugin em Android,
   mantendo o `createJarvisRealtime` original para desktop/PWA e o gravador para ditado.

### F2 — Android bloqueado e controles

8. Estender o serviço Android com estado Live, notificação de pause/resume/stop, áudio focus,
   reconexão limitada e proteção contra parar o Live no `onStop` da Activity.
9. Adicionar testes de lifecycle/estado no transform e atualizar `mobile/README.md`/`mobile/BUILD.md`
   com o requisito de iniciar visível e a matriz física.

### F3 — iOS Live visível

10. Criar o módulo Swift/Capacitor do Live em `mobile/plugins/jarvis-live/ios/Sources/`, com
    `Package.swift`/podspec e testes unitários de validação de estado/permissão.
11. Integrar o peer/data channel iOS, `AVAudioSession` e o bridge WebView; adicionar os transforms
    de Info.plist/background audio sem ativar wake word.

### F4 — iOS bloqueado e controles

12. Implementar interrupções, mudança de rota, `MPRemoteCommandCenter`/controles de mídia e release
    determinístico em `pause`, `stop`, erro e processo encerrado.
13. Atualizar `mobile/apply-context-native.test.mjs` ou um teste de transform dedicado para garantir
    que `UIBackgroundModes=audio` só entra no build Live aprovado e não habilita `location` por efeito
    colateral.

### F5 — hardening e release

14. Cobrir reconexão, duplicação de `requestId`, dois devices, restart do Hub e flag de rollback em
    `apps/hub/src/liveSession.test.ts` e nos testes e2e do Hub.
15. Atualizar `docs/mobile.md`, `docs/personal-assistant/mobile.md`, `mobile/plugins/jarvis-live/README.md`
    e as notas de release sem afirmar validação física não executada.
16. Rodar typecheck, suíte completa, build Android release, archive Apple no Mac e a matriz física;
    depois executar revisão adversarial e gate antes de qualquer merge/release.

## 12) DoR / DoD

### Definition of Ready

- contratos `live_*`, plugin e estados fechados;
- dependências VOZ-01/02/03 lidas e conflitos explicitamente resolvidos;
- sem DDL, ticket e estado efêmeros definidos;
- invariantes de segredo, foco, lifecycle, reconexão e destino do Runner;
- fluxo feliz + pelo menos cinco bordas;
- oito cenários Gherkin;
- tabela de verificação com a limitação Windows/Mac explícita;
- plano em passos pequenos com arquivos nomeados;
- **status aprovado pelo dono; o código pode iniciar pelo B0**.

### Definition of Done

- spec aprovada e sem drift;
- `npm run check` verde;
- testes Hub/mobile e UI verdes;
- build Android release verde;
- build/archive e teste físico iOS executados em Mac/Xcode;
- Android real validado bloqueado e com notificação;
- pause/resume/stop liberam o microfone e não duplicam ações;
- logs não expõem segredo, áudio ou transcript;
- review e gate do pipeline aprovados;
- documentação atualizada com evidência real e riscos residuais.
