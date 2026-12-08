---
feature_id: VOZ-06-gpt-live-client-delegation
tldr: "Migrar as conversas Live do Jarvis para o GPT-Live com delegação client-side e chave confinada ao Hub."
title: "GPT-Live no telefone, Electron e Hub"
owner: "Jonathan / Codex"
status: approved
risk_level: high
stack: "TypeScript + browser JavaScript + Android/Kotlin + iOS/Swift"
services_affected: [hub, web, mobile, android, ios, docs]
dependencies: [VOZ-04-mobile-gpt-live, VOZ-05-jarvis-only-mobile-wake]
schema_required: false
schema_dependencies: []
links:
  design: "WebRTC de mídia direto para GPT-Live; Hub autentica, negocia SDP, autoriza e executa delegações."
  api: "OpenAI GPT-Live /v1/live/sessions com delegation.type=client."
approval_evidence: "O dono aprovou a implementação do caminho GPT-Live, do pareamento seguro e do uso da chave exclusivamente no Hub neste turno."
revision_note: "A implementação mantém os endpoints Realtime legados para wake/compatibilidade, mas o botão de conversa contínua do navegador e o host nativo passam a usar GPT-Live."
---

# Executable spec

## 1) Resultado esperado

Depois de autenticar o Jarvis uma vez no aplicativo, o usuário inicia uma conversa contínua por
voz no Electron/WebView ou no Android/iOS. O microfone e o fone do dispositivo ficam ligados ao
WebRTC do GPT-Live; o Hub permanece como autoridade de identidade, sessão, Runner, permissões,
confirmações e execução. O áudio não passa pelo Hub.

## 2) Segurança e autenticação

- No caminho GPT-Live deste spec, `OPENAI_API_KEY` ou o alias legado `JARVIS_OPENAI_API_KEY` só é
  lido pelo Hub. O listener Python legado de desktop continua fora deste caminho e preserva seu
  transporte Realtime existente; ele não deve receber a chave quando for instalado em um Runner
  remoto que usa o cliente Electron/WebView.
- O navegador autenticado recebe apenas a resposta SDP; o host nativo recebe somente ticket de uso
  único e token opaco de retomada, já existentes no controlador `LiveSessionController`.
- O dispositivo nunca recebe a chave da OpenAI, cookie do ChatGPT ou credencial permanente.
- O pareamento dispositivo→Hub continua sendo a federação local baseada na sessão autenticada do
  proprietário. Workload identity federation do Hub→OpenAI permanece uma opção operacional futura,
  condicionada ao provedor de identidade disponível, sem inventar um provedor no aplicativo.

## 3) Contrato GPT-Live

- O Hub chama `POST https://api.openai.com/v1/live/sessions` com
  `session.model=gpt-live-1.1`, `session.audio.output.voice`, instruções do Jarvis e
  `session.delegation={type:"client", acknowledgement_delay_ms:800}`.
- O Hub envia `transport={type:"webrtc",sdp}` e devolve apenas `transport.sdp` ao cliente.
- O cliente escuta `session.input_transcript.delta` e acumula a fala corrente.
- Ao receber `session.delegation.created`, envia imediatamente um `session.thinking.append` vazio
  para evitar confirmação automática e, após uma pequena janela para os últimos deltas, envia ao Hub
  `live_delegation`/`gpt_live_delegation` com `delegationId`, `requestId` e texto transcrito.
- O Hub executa o fluxo existente de `conversationRequest`, aplica as permissões do proprietário e
  do Runner e devolve resultado verificado. O cliente envia esse resultado como
  `session.commentary.append` usando o mesmo `delegationId`; não usa `response.create`.

## 4) Foco de áudio, ociosidade e failover

- O Hub mantém uma única autoridade de foco: só pode existir uma sessão Live em `starting`, `active`,
  `paused`, `reconnecting` ou `stopping`, independentemente de ser navegador/Electron, Android ou iOS.
  Enquanto esse estado existir, o listener wake, o ditado legado e o Realtime não recebem áudio.
- Toda abertura e encerramento é idempotente. O encerramento passa por `stopping`, emite evento para o
  dispositivo que está usando o Live e espera o fechamento do provedor (`session.closed`) antes de
  liberar o foco. Se o cliente, a rede ou o provedor não responderem, o watchdog do Hub finaliza após
  a janela de segurança e libera o foco sem depender de um ACK.
- Atividade de fala, transcrição, resposta e delegação renova `lastActivityAt`. O default do Jarvis é
  avisar 15 s antes e encerrar após 120 s sem atividade; o limite e a janela de encerramento são
  configuráveis no Hub. O cliente também envia `session.close` e espera `session.closed` para evitar
  deixar uma sessão metered aberta.
- O usuário é notificado por evento de aviso/encerramento. Depois de finalizado, pode iniciar outra
  sessão dizendo “Jarvis” quando o listener for restaurado ou usando o botão de Live.

## 5) Escopo

Incluído: endpoint GPT-Live no Hub, protocolo de delegação do Hub, conversa GPT-Live no navegador/
Electron, host nativo Android/iOS, testes do adaptador e documentação operacional.

Fora de escopo: OAuth com cookies do ChatGPT, envio de chave para dispositivo, áudio PCM pelo Hub,
troca automática de aparelho durante a mesma sessão, workload identity federation sem um provedor
configurado e remoção dos fluxos Realtime legados usados pelo wake/listener.

## 6) Critérios de aceite

1. `npm run typecheck` e `npm test` passam.
2. Um SDP inválido, resposta sem SDP ou erro HTTP do OpenAI falha sem expor chave ou corpo ilimitado.
3. Uma delegação repetida pelo mesmo `requestId` não executa o Runner duas vezes.
4. O navegador e Android/iOS retornam o resultado pelo `delegationId` correto.
5. O Hub reiniciado invalida sessões/tickets em memória e não deixa credenciais OpenAI no cliente.
6. Uma segunda abertura de Live ou de qualquer escuta concorrente é recusada enquanto o foco único
   estiver ocupado; após encerramento confirmado ou fail-safe, uma nova abertura é possível.
7. A ociosidade emite aviso, encerra graciosamente e libera o foco mesmo sem ACK, sem deixar o usuário
   sem evento de estado.
