# `@jarvis/live`

Plugin Capacitor do GPT Live móvel do Jarvis.

## Contrato

O WebView pede ao Hub um `live_open` depois de o proprietário abrir uma sessão. O plugin recebe um
ticket curto de uso único e um `resumeToken` efêmero. O aparelho abre um socket nativo somente para
sinalização, estado e delegações; o Hub negocia `POST /v1/live/sessions` e devolve o SDP, enquanto a
mídia de voz usa WebRTC direto com o GPT-Live. Nenhuma chave da OpenAI e nenhum PCM passam pelo Hub.
Quando o GPT-Live cria uma delegação `client`, o aparelho envia a transcrição ao Hub e devolve o
resultado verificado por `session.commentary.append` usando o mesmo `delegation_id`.

O Live deve ser iniciado com o aplicativo visível. Depois de ativo, Android usa foreground service de
microfone com notificação e iOS usa `AVAudioSession`/áudio de fundo. O botão, a notificação Android e
os controles de mídia iOS compartilham pause, retome e pare. Uma queda transitória usa no máximo cinco
retomadas com backoff; após a janela do Hub a sessão termina com erro explícito.

O Hub mantém o foco de áudio como autoridade global: enquanto há uma sessão Live em `starting`,
`active`, `paused`, `reconnecting` ou `stopping`, nenhum listener wake/ditado concorrente recebe uma
concessão. Ociosidade gera `live_idle_warning`/`gpt_live_idle_warning` para o usuário e depois um pedido
de encerramento gracioso; o cliente envia `session.close`, espera `session.closed` e confirma o fechamento.
Se o cliente, a rede ou o provedor não confirmarem dentro da janela, o Hub faz o fail-safe, libera o
foco e notifica o dispositivo. Para iniciar novamente, diga “Jarvis” depois que o listener for restaurado
ou use o botão de Live.

## Build e validação

```sh
cd mobile
npm install
npx cap sync android
npm run android:debug
```

O build Android pode ser executado em Windows, macOS ou Linux com o SDK configurado. O build e o
archive iOS exigem macOS/Xcode; este checkout Windows não afirma compilação ou teste físico iOS.
Valide em aparelho real: início visível, bloqueio, pause/resume/stop, notificação, Bluetooth, perda e
retorno de rede, permissão revogada e force-stop. iOS também requer chamada/interrupção, rota de áudio
e controles da tela bloqueada.

Para rollback imediato no Hub, defina `JARVIS_MOBILE_LIVE=0`; novas aberturas são rejeitadas e o
caminho de ditado/wake continua separado.
