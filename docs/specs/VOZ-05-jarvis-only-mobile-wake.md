---
feature_id: VOZ-05-jarvis-only-mobile-wake
tldr: >
  Tornar Jarvis o único gatilho de voz suportado no PC e no Android,
  oferecer somente Jarvis ou Desativada no mobile e substituir o modelo
  Hey Jarvis por um classificador Jarvis real antes de gerar o APK.
title: Jarvis como único gatilho de voz
owner: Jarvis
status: approved
risk_level: high
stack: "TypeScript + browser JavaScript + Python + Android/Kotlin"
services_affected:
  - apps/hub
  - apps/hub/web
  - services/voice
  - mobile
  - tests
  - docs
dependencies:
  - VOZ-04-mobile-gpt-live
  - SET-01-listener-status-settings-context
schema_required: false
schema_dependencies: []
links:
  roadmap: "Discovery aprovada neste turno: somente Jarvis e Desativada"
  design: "Modelo local dedicado; sem SpeechRecognizer e sem geração dinâmica nesta fase"
  adr: "Nenhum ADR específico localizado; as decisões estão registradas nesta especificação"
---

# 0. Status, decisões e gate

Esta especificação transforma o detalhamento aprovado para o novo contrato de
wake word em um plano executável. O usuário aprovou o documento e o código
desta entrega. O usuário também confirmou que a produção de um modelo
`jarvis.onnx` real é pré-requisito para o APK. O usuário aprovou:

- `Jarvis` como o único gatilho;
- `Desativada` como o único estado alternativo no mobile;
- produção de um artefato real `jarvis.onnx` antes do novo APK;
- ausência de `Hey Jarvis`, `Nexo`, `Vexa` e frases livres nesta fase.

O status acima é `approved`. Nenhum commit, push, merge ou release está
autorizado por esta aprovação.

## 0.1 Gate de revisão

O revisor deve confirmar que:

1. o modelo `hey_jarvis.onnx` não será renomeado nem usado como substituto;
2. a configuração mobile terá somente `Desativada` e `Jarvis`;
3. `foreground` continuará sendo apenas o modo interno de ciclo de vida do
   Android, com o label de produto `Jarvis (app aberto)`;
4. a geração/download de modelos personalizados fica fora desta entrega;
5. a entrega não será considerada concluída sem `jarvis.onnx`, hash do
   artefato e validação acústica mínima;
6. commit, push, merge e release continuam sendo gates separados.

# 1. Contexto e problema

## 1.1 Sintoma observado

O APK informa que está armado, mas não reage de forma confiável a `Jarvis`.
O log nativo registra o modelo `hey_jarvis.onnx`, enquanto a configuração do
Hub permite editar `wakePhrase` e a interface apresenta `Jarvis` como valor.

Isso cria uma divergência entre:

- a frase exibida ao usuário;
- a frase persistida no Hub;
- o keyword enviado pela WebView;
- o modelo efetivamente carregado pelo Android.

## 1.2 Evidência no código atual

O gerador Android fixa `DEFAULT_MODEL = "hey_jarvis.onnx"` e
`DEFAULT_KEYWORD = "Hey Jarvis"`. O plugin também rejeita qualquer keyword
que não seja `hey_jarvis`. A WebView, entretanto, aceita `Jarvis` e mantém um
campo de frase configurável. O pacote Android atual contém os modelos de
característica compartilhados e `hey_jarvis.onnx`, mas não contém
`jarvis.onnx`.

## 1.3 Causa técnica

Um modelo wake word é um classificador acústico treinado para uma sequência
específica. Trocar o label, o nome do arquivo ou o texto em uma preferência
não transforma o classificador de `Hey Jarvis` em um classificador de
`Jarvis`.

O openWakeWord oferece treinamento de modelos personalizados, mas o modelo
precisa ser produzido e avaliado antes de ser carregado no aplicativo. A
entrega deve preferir falha explícita de modelo ausente a armar um modelo de
outra frase.

# 2. Objetivo, escopo e não escopo

## 2.1 Objetivo

Entregar um fluxo coerente em que:

1. o PC reconhece somente `Jarvis`;
2. o Android oferece somente `Desativada` ou `Jarvis (app aberto)`;
3. o Android carrega um `jarvis.onnx` real e verificável;
4. Live e wake não disputam o microfone;
5. preferências antigas não fazem o aplicativo voltar a `Hey Jarvis`;
6. a interface não promete suporte a frases que não possuem modelo;
7. o novo APK pode ser validado por log, testes e teste físico.

## 2.2 Escopo incluído

- Produção/integração do artefato `jarvis.onnx`.
- Atualização do gerador nativo Android e dos assets.
- Contrato do plugin limitado ao keyword `jarvis`.
- Migração de configurações antigas de wake para `Jarvis`.
- Remoção do campo de frase livre do fluxo de wake.
- Selector mobile com `Desativada` e `Jarvis (app aberto)`.
- Estado desativado sem iniciar microfone ou listener nativo.
- Pausa do wake durante Live e retomada somente quando aplicável.
- Testes TypeScript, Python, WebView e Android/build.
- Documentação e mensagens de diagnóstico coerentes.

## 2.3 Escopo negativo explícito

Não faz parte desta entrega:

- `Hey Jarvis` como opção ou fallback;
- `Nexo`, `Vexa` ou qualquer terceira palavra;
- campo de texto livre para escolher uma frase;
- gerar um novo modelo a cada alteração de configuração;
- serviço online de treinamento, catálogo ou distribuição de modelos;
- download de modelo em runtime pelo APK;
- uso de `SpeechRecognizer` para detectar wake;
- wake em segundo plano quando o app não está visível;
- wake simultâneo durante uma sessão Live;
- reescrita do protocolo de Live;
- implementação de wake nativo para iOS nesta entrega;
- commit, push, merge, release ou remoção de branches.

O serviço de geração/registro de modelos continua uma extensão futura. Para
esta entrega há um único modelo fixo e o APK deve continuar funcionando sem
depender de uma rede para baixar o detector na primeira execução.

# 3. Decisões e invariantes

## 3.1 Estados de produto

O mobile terá exatamente dois valores visíveis:

| Valor visível | Valor persistido compatível | Efeito |
| --- | --- | --- |
| Desativada | `mobileWakeMode = "disabled"` | Não iniciar o serviço, não abrir microfone |
| Jarvis (app aberto) | `mobileWakeMode = "foreground"` | Armar `jarvis.onnx` somente com o app visível |

`foreground` permanece por compatibilidade de código, mas não deve aparecer
como termo técnico para o usuário.

## 3.2 Configuração do Hub

Os valores canônicos passam a ser:

    wakeModel: "jarvis"
    wakePhrase: "Jarvis"
    wakeMode: "custom_stt"

Qualquer valor antigo de `wakePhrase`, incluindo `Hey Jarvis`, `José`, outro
nome ou vazio, deve ser normalizado para `Jarvis` no carregamento e no save.
Não deve haver uma rota de configuração que persista uma frase arbitrária.

## 3.3 Contrato nativo

O plugin Android deve aceitar somente:

    keyword: "jarvis"
    mode: "disabled" | "foreground"

Pedidos com keyword ausente podem usar `jarvis` como default. Pedidos com
qualquer outro keyword devem retornar erro explícito e não iniciar o serviço.

O serviço deve registrar o modelo efetivamente carregado no diagnóstico:

    engine=openwakeword;model=jarvis.onnx;keyword=Jarvis

Se o asset estiver ausente, inválido ou incompatível, o serviço deve:

- permanecer parado;
- publicar `running=false` e `error=true`;
- registrar erro sanitizado sem áudio ou transcrição;
- informar que o modelo Jarvis não está instalado;
- nunca carregar `hey_jarvis.onnx` como fallback.

## 3.4 Ciclo de vida e Live

- Com `mobileWakeMode = disabled`, `wakeStart` não deve ser chamado durante
  inicialização, reconexão ou retorno de tela.
- Com `foreground`, o serviço só pode ser iniciado quando o documento estiver
  visível e o dispositivo nativo estiver autorizado.
- Ao iniciar Live, o wake deve ser pausado antes da captura WebRTC.
- Enquanto Live estiver ativo, pausado, reconectando ou parando, o wake não
  deve reabrir o microfone.
- Ao encerrar Live, o wake só volta se a configuração ainda for `foreground`,
  o app estiver visível e a lease nativa continuar válida.
- Ao minimizar ou bloquear, o wake deve parar.

## 3.5 Artefato do modelo

O artefato `jarvis.onnx` deve ter:

- origem documentada;
- versão do treinamento;
- hash SHA-256 registrado no build;
- compatibilidade com o mesmo extrator de características usado pelo APK;
- threshold configurado e documentado;
- avaliação de falso positivo e falso negativo em ambiente brasileiro.

O modelo não pode ser obtido renomeando `hey_jarvis.onnx`.

# 4. Fluxos de usuário

## 4.1 Ativar Jarvis no mobile

1. O usuário abre Configurações → Voz.
2. Escolhe `Jarvis (app aberto)`.
3. O Hub salva `mobileWakeMode = foreground`, `wakeModel = jarvis` e
   `wakePhrase = Jarvis`.
4. Com a tela visível, a WebView solicita `wakeStart({ keyword: "jarvis" })`.
5. O serviço carrega `jarvis.onnx` e publica `running=true`, sem erro.
6. O log registra `listener_armed` com o modelo Jarvis.

## 4.2 Desativar wake

1. O usuário escolhe `Desativada`.
2. O Hub salva `mobileWakeMode = disabled`.
3. A WebView chama `wakeStop` quando necessário.
4. O serviço encerra a captura e libera o microfone.
5. Uma reabertura da WebView, reconexão ou retorno ao app não reinicia o
   listener enquanto a preferência continuar desativada.

## 4.3 Modelo ausente

1. O usuário escolhe Jarvis em um APK sem `jarvis.onnx`.
2. O plugin rejeita a inicialização com erro de modelo ausente.
3. A interface mostra que o APK precisa ser atualizado/reinstalado.
4. A interface não diz que o listener está escutando.
5. O plugin não tenta `hey_jarvis.onnx`.

## 4.4 Live e wake

1. Jarvis está armado com o app aberto.
2. O usuário toca no botão Live ao lado de Tarefas.
3. O wake é pausado antes do início do WebRTC.
4. Live assume o microfone.
5. Ao parar o Live, Jarvis volta somente se ainda estiver habilitado e visível.

# 5. Contratos técnicos

## 5.1 Configuração da WebView

Não será criada uma nova chave persistida nesta fase. O contrato existente
continua usando:

    type MobileWakeMode = "disabled" | "foreground";

As funções de normalização devem produzir sempre:

    type CanonicalWakeConfig = {
      wakeModel: "jarvis";
      wakeMode: "custom_stt";
      wakePhrase: "Jarvis";
      mobileWakeMode: MobileWakeMode;
    };

## 5.2 Contrato do plugin

O contrato TypeScript deve refletir a restrição real:

    start(options?: {
      keyword?: "jarvis";
      mode?: "disabled" | "foreground";
    }): Promise<void>;

O resultado de status deve continuar compatível com o contrato de diagnóstico
existente e incluir, quando disponível:

    {
      running: boolean;
      error: boolean;
      mode: "disabled" | "foreground";
      keyword: "jarvis";
      phrase: "Jarvis";
      model: "jarvis.onnx";
      errorCode?: "MODEL_MISSING" | "MODEL_INVALID" | "MIC_UNAVAILABLE";
    }

Se adicionar os campos quebrar o contrato atual, eles devem ser aditivos e
não substituir `running`/`error`.

## 5.3 Asset e build

O gerador Android deve declarar `jarvis.onnx` como asset necessário. O build
deve falhar se:

- o arquivo não existir;
- o hash esperado não corresponder;
- a geração nativa continuar contendo `hey_jarvis` como modelo ativo;
- os testes detectarem fallback para Hey Jarvis.

O texto `Hey Jarvis` pode permanecer somente em documentação histórica ou em
teste de migração explicitamente marcado; não pode aparecer como label,
keyword default, modelo default ou mensagem de operação.

# 6. Modelo de dados e persistência

Não haverá banco, migration ou nova tabela.

Preferências antigas são migradas em memória e no próximo save:

| Entrada antiga | Saída canônica |
| --- | --- |
| `wakePhrase = "Jarvis"` | `Jarvis` |
| `wakePhrase = "Hey Jarvis"` | `Jarvis` |
| qualquer frase customizada | `Jarvis` |
| `wakeModel = "hey_jarvis"` | `jarvis` |
| `mobileWakeMode = "disabled"` | `disabled` |
| `mobileWakeMode = "foreground"` | `foreground` |

Não apagar outras preferências do usuário.

# 7. UI/UX e acessibilidade

- O selector não deve apresentar campo de texto livre.
- O label deve explicar `Jarvis (app aberto)`.
- `Desativada` deve explicar que nenhum microfone fica ativo para wake.
- O estado do modelo ausente deve ser distinto de listener desativado.
- O status não pode depender apenas de cor, ícone ou notificação sonora.
- A busca de Configurações deve encontrar “Jarvis” e “Desativada”.
- Durante Live, o controle de wake deve explicar que o microfone está sendo
  usado pelo Live, quando o componente já possuir suporte a hint/ARIA.
- O controle não deve emitir o beep de reconhecimento antigo.

# 8. Segurança e privacidade

- O APK não recebe chave de API por causa do wake.
- O modelo é um asset local; áudio só segue o fluxo já autorizado depois do
  wake/Live.
- Diagnósticos não registram áudio, transcrição ou token.
- O hash do modelo deve ser verificado no build e, se houver distribuição
  externa futura, também antes da instalação.
- Um modelo ausente ou inválido não pode ser substituído silenciosamente por
  outro modelo.

# 9. Observabilidade

Eventos mínimos esperados no diagnóstico Android:

- `start_requested` com `keyword=jarvis`;
- `model_load_started` com `model=jarvis.onnx`;
- `listener_armed` com `engine=openwakeword;model=jarvis.onnx`;
- `wake_detected` com `phrase=Jarvis`;
- `stop_requested`;
- `model_error` com código sanitizado quando aplicável.

O diagnóstico não deve registrar a frase completa do comando do usuário.

# 10. Casos de borda

1. Preferência antiga `Hey Jarvis` deve virar `Jarvis` sem iniciar o modelo
   antigo.
2. Preferência antiga `José` deve virar `Jarvis`, sem alegar suporte a José.
3. Duas chamadas concorrentes de `wakeStart` devem resultar em uma sessão e
   nenhuma segunda captura.
4. `wakeStop` repetido deve ser idempotente.
5. A WebView deve abrir com `Desativada` sem chamar `wakeStart`.
6. A WebView deve continuar desativada após reconexão do Hub.
7. O Live não pode iniciar enquanto o wake ainda mantém o microfone.
8. O wake não pode voltar depois do Live se o usuário tiver escolhido
   `Desativada` durante a sessão.
9. O APK sem asset Jarvis deve falhar explicitamente.
10. O APK com asset Jarvis corrompido deve falhar explicitamente.
11. O build não pode passar se o nome/modelo ativo ainda for `hey_jarvis`.
12. Uma pronúncia brasileira diferente de uma gravação de treinamento deve ser
   tratada como risco de validação, não como motivo para reativar
   `SpeechRecognizer`.

# 11. Critérios de aceite e cenários Gherkin

## 11.1 Critérios de aceite

- O Hub persiste somente `wakePhrase = Jarvis` e `wakeModel = jarvis`.
- O mobile apresenta apenas `Desativada` e `Jarvis (app aberto)`.
- O Android não contém nem carrega `hey_jarvis.onnx` como modelo ativo.
- `jarvis.onnx` existe, possui hash registrado e compila dentro do APK.
- O modo desativado não inicia o serviço nem o microfone após reload/reconnect.
- O Live pausa o wake e não há duas capturas simultâneas.
- O plugin rejeita keywords diferentes de `jarvis`.
- O modelo ausente/corrompido gera erro explícito.
- Testes do Hub, listener, WebView e build Android passam.
- Há evidência de teste físico no Motorola ou a pendência é explicitamente
  reportada; build automatizado sozinho não conta como validação acústica.

## 11.2 Cenários Gherkin

### Cenário 1 — seleção de Jarvis

    Given o usuário está na configuração de Voz mobile
    When ele escolhe "Jarvis (app aberto)"
    Then a preferência deve ser mobileWakeMode = foreground
    And wakeModel deve ser jarvis
    And wakePhrase deve ser Jarvis
    And o plugin deve receber keyword = jarvis

### Cenário 2 — desativação persistente

    Given o wake mobile está armado
    When o usuário escolhe "Desativada"
    Then o serviço deve parar
    And nenhuma chamada posterior de inicialização deve armar o microfone
    And o comportamento deve permanecer após reload e reconexão

### Cenário 3 — migração de Hey Jarvis

    Given a preferência salva contém wakePhrase = "Hey Jarvis"
    When o Hub carrega a configuração
    Then a configuração canônica deve ser Jarvis
    And o APK não deve carregar hey_jarvis.onnx

### Cenário 4 — modelo Jarvis ausente

    Given o APK não possui jarvis.onnx
    When o usuário ativa Jarvis
    Then o serviço deve permanecer parado
    And o status deve reportar MODEL_MISSING
    And nenhum modelo Hey Jarvis deve ser usado como fallback

### Cenário 5 — Live assume o microfone

    Given Jarvis está armado com o app aberto
    When o usuário inicia o Live
    Then o wake deve ser pausado antes da captura Live
    And não deve existir duas capturas de microfone
    And ao parar o Live Jarvis só deve voltar se ainda estiver habilitado

### Cenário 6 — keyword inválido

    Given um chamador envia keyword = "hey_jarvis"
    When o plugin recebe a chamada
    Then deve rejeitar a chamada
    And não deve iniciar o serviço

# 12. Plano de implementação em baby steps

1. **Fechar o artefato do modelo**
   - Auditar o pipeline de treinamento e as dependências Python disponíveis.
   - Produzir `jarvis.onnx` sem renomear `hey_jarvis.onnx`.
   - Registrar origem, versão, threshold e SHA-256.
   - Executar um teste mínimo de inferência e registrar limitações acústicas.

2. **Adicionar o asset com teste de integridade**
   - Atualizar `mobile/apply-android-native.mjs` para baixar/copiar
     `jarvis.onnx` de uma origem explícita e verificável.
   - Atualizar os testes do gerador para rejeitar o modelo antigo como default.
   - Não incluir download runtime.

3. **Fixar o contrato nativo**
   - Atualizar `mobile/plugins/jarvis-wake/definitions.ts`.
   - Atualizar o Kotlin gerado pelo script para aceitar somente `jarvis`.
   - Implementar os erros de modelo ausente/inválido e os diagnósticos.

4. **Fixar a configuração do Hub**
   - Atualizar a normalização em `apps/hub/web/app.js` e o contrato do Hub.
   - Migrar frases/modelos antigos para Jarvis.
   - Remover o input de texto livre e manter somente Jarvis/Desativada no
     mobile.

5. **Corrigir ciclo de vida e Live**
   - Verificar `applyNativeWakeMode`, `pauseWakeForNativeLive` e
     `resumeWakeAfterNativeLive`.
   - Garantir que `disabled` vença reconexão, reload e retorno ao foreground.
   - Cobrir chamadas concorrentes e encerramento idempotente.

6. **Atualizar PC, mensagens e documentação**
   - Normalizar o listener Python para Jarvis-only.
   - Remover textos operacionais que chamam Hey Jarvis de opção atual.
   - Preservar referências históricas somente quando marcadas como migração.

7. **Validar e revisar adversarialmente**
   - Recompilar o APK debug/release.
   - Rodar typecheck, testes TypeScript, testes Python e UI.
   - Auditar todas as referências a `hey_jarvis`, `Hey Jarvis`, `wakePhrase`,
     `mobileWakeMode` e `wakeStart`.
   - Testar sem modelo, com modelo corrompido, com Live e com reconexão.
   - Realizar teste físico ou registrar claramente a pendência.

# 13. Matriz de verificação executável

| Evidência | Comando/check | Resultado esperado |
| --- | --- | --- |
| Tipos | `npm run typecheck` | exit 0 |
| Testes do projeto | `npm test` | todos passam |
| Gate local | `npm run check` | typecheck e testes passam |
| Testes Python do wake | comando definido pelo pacote de voz após auditoria | todos passam |
| Gerador nativo | `node --check mobile/apply-android-native.mjs` | exit 0 |
| Build Android | `npm run build:android` | APK compila com `jarvis.onnx` |
| Build Android release | `npm run build:android:release` | release compila sem modelo antigo |
| UI | `npm run test:ui:personal` | cenários Jarvis/Desativada passam |
| Referências | `rg "hey_jarvis|Hey Jarvis|jarvis.onnx|wakePhrase|mobileWakeMode" mobile apps services scripts docs` | cada ocorrência revisada |
| Integridade | hash do asset no build | corresponde ao manifesto/fixture |
| Teste físico | Motorola com app visível | Jarvis detecta e Desativada não escuta |

# 14. Rollback

O rollback é de código e do APK. Não há migration ou alteração destrutiva de
preferências. Se `jarvis.onnx` apresentar falsos positivos ou negativos
inaceitáveis, a release não deve ser distribuída; o problema deve ser corrigido
no modelo e no hash antes de novo build. Não é permitido reverter
silenciosamente para `hey_jarvis.onnx`.
