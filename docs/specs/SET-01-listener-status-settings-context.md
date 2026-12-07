---
feature_id: SET-01-listener-status-settings-context
tldr: >
  Corrigir o contrato de estado do listener de escuta para separar presença,
  captura, habilitação e saúde do microfone; reorganizar as configurações por
  intenção e aplicar visibilidade contextual, preservando IDs, persistência e
  compatibilidade com clientes antigos.
title: Estado honesto do listener e configurações contextuais
owner: Jarvis
status: approved
risk_level: high
stack: "TypeScript + browser JavaScript + PowerShell"
services_affected:
  - apps/hub
  - apps/hub/web
  - scripts
  - tests
  - docs
dependencies:
  - VOZ-01-voz-em-qualquer-lugar
  - VOZ-03-listener-ownership-and-orchestrator
  - VOZ-04-mobile-gpt-live
schema_required: false
schema_dependencies: []
links:
  roadmap: "Discovery aprovada neste turno: F1–F5"
  design: "Abordagem B aprovada neste turno"
  adr: "Nenhum ADR específico localizado; as decisões estão registradas nesta especificação"
---

# 0. Status, decisões e gate

Esta especificação transforma a discovery aprovada para F1–F5 em um contrato
executável. O usuário aprovou o documento e o código desta entrega; o status
acima é `approved`.

Decisões já aprovadas:

- O trabalho será feito pela abordagem B: contrato aditivo no backend,
  registro central de configurações, agrupamento visual e regras de contexto.
- F1–F5 fazem parte do escopo inicial.
- IDs de DOM, chaves persistidas e o comportamento de autorização existente
  serão preservados.
- Não haverá limpeza de branches, push ou alteração de histórico como parte
  desta feature.

## 0.1 Critério de saída da revisão

O documento passou a `approved` depois que o usuário confirmou que:

1. os estados online, active, enabled e mic representam as distinções
   desejadas;
2. o agrupamento e as regras de contexto atendem ao uso diário;
3. o escopo negativo e a estratégia de compatibilidade estão corretos.

# 1. Contexto e problema

## 1.1 Sintoma observado

Após instalar uma nova versão, a interface continua exibindo:

    PC: listener da escuta não está conectado (rode scripts/install-wake.ps1 nesta máquina).

A investigação da máquina mostrou que a tarefa agendada JarvisWake existe,
está em execução, inicia scripts/start-wake.ps1 e o processo
wake_listener.py está ativo. O log do listener também registra conexões com o
Hub. Portanto, a mensagem atual mistura dois problemas diferentes:

- presença/conexão do processo listener;
- falha ou ausência de dispositivo de microfone durante a captura.

## 1.2 Causa técnica

No Hub, wakeRegisteredSockets representa sockets autenticados e registrados,
enquanto wakeClients representa sockets que obtiveram a lease de ingresso de
voz. O campo atual listener.connected é calculado a partir de
wakeClients.size. Quando o listener está autenticado, mas está aguardando a
lease, a interface o apresenta como desconectado. Quando a captura está ativa,
mas o Windows Audio não fornece um microfone, a mensagem de instalação também
pode ser escolhida antes da mensagem específica de microfone.

## 1.3 Problema de configurações

O modal de configurações contém 14 painéis e centenas de elementos com regras
dispersas entre HTML, app.js e conversation.js. Há regras especiais para
owner, shell nativo, wake do PC, wake mobile e Live, mas não há um registro
único que explique:

- a intenção de cada configuração;
- o grupo visual ao qual ela pertence;
- as condições de plataforma, permissão e recurso;
- o que deve aparecer durante o Live.

Isso torna a interface difícil de revisar e aumenta o risco de uma atualização
deixar configurações antigas visíveis ou esconder uma configuração necessária.

# 2. Objetivo, escopo e não escopo

## 2.1 Objetivo

Entregar uma primeira refatoração segura que:

1. mostre um estado honesto do listener do PC;
2. diferencie listener online de captura ativa;
3. associe falhas de microfone à causa correta;
4. organize as configurações por intenção;
5. aplique visibilidade contextual sem apagar nem reescrever preferências;
6. mantenha compatibilidade com clientes e testes que ainda leem
   listener.connected.

## 2.2 Escopo incluído

- F1 — contrato e apresentação do estado do listener.
- F2 — registro central de seções, grupos e regras de visibilidade.
- F3 — agrupamento visual dos painéis existentes.
- F4 — contexto de plataforma, owner, wake e Live.
- F5 — limpeza de regras duplicadas, fallback de compatibilidade e testes.
- Atualização dos testes diretamente afetados.
- Atualização da documentação mínima necessária para explicar os estados.

## 2.3 Escopo negativo explícito

Não faz parte desta entrega:

- reescrever a UI nativa Android ou iOS;
- alterar o protocolo de Live ou a política de lease/ownership definida em
  VOZ-03 e VOZ-04;
- fazer o Live adquirir, substituir ou liberar uma lease adicional;
- corrigir o driver, permissão ou hardware do microfone do Windows;
- remover chaves persistidas, apagar configurações antigas ou fazer migração
  destrutiva;
- criar tabelas, migrations ou novos serviços;
- introduzir um novo sistema de permissões;
- renomear IDs de DOM usados por automação ou testes existentes;
- fazer push, merge, limpeza de branches ou outras operações de Git.

# 3. Requisitos funcionais e invariantes

## 3.1 Estado do listener

O evento WebSocket wake_state deve continuar sendo enviado apenas a sockets
autenticados, mas seu objeto listener deve conter campos aditivos com
semântica explícita:

- online: quantidade de sockets autenticados que concluíram wake_hello e
  estão registrados no Hub. É presença do listener, não captura.
- active: quantidade de sockets que possuem o ingresso/lease de voz ativo.
  É captura autorizada, não presença do processo.
- connected: alias numérico legado do estado de captura ativa. Nesta primeira
  versão ele permanece equivalente a active para não quebrar clientes antigos.
  Novos consumidores não devem usar este campo.
- wakeModel, wakeMode, wakePhrase: permanecem informativos e compatíveis
  com o contrato atual.
- mic: permanece um estado fechado do microfone, usando os valores já
  existentes quando disponíveis: ok, error, silent ou estado desconhecido.
- micError: mensagem curta e sanitizada para diagnóstico local, quando
  houver. Não pode conter token, áudio, transcrição ou segredo.
- device: nome sanitizado do dispositivo, quando o listener já o fornece.

O campo top-level enabled continua representando a preferência de escuta
habilitada. Ele não pode ser inferido de online ou active.

### 3.1.1 Invariantes

- online > 0 significa que há listener autenticado, mesmo que
  active === 0.
- active > 0 implica que pelo menos um listener está online.
- online === 0 não deve, sozinho, produzir a instrução de instalar o
  listener quando enabled === false; nesse caso a interface deve informar
  que a escuta está desativada.
- Um erro de microfone só deve ser apresentado como erro de microfone quando
  houver listener online/ativo suficiente para sustentar essa conclusão.
- A desconexão e a limpeza de sockets devem atualizar as contagens sem deixar
  um socket fechado contado como online ou ativo.
- A implementação deve ser segura para reconexão, duplicação acidental de
  wake_hello e ordem inversa de encerramento de lease e socket.

## 3.2 Texto de status no Hub

O formatter de status deve priorizar estados nesta ordem:

| Condição | Estado visual | Intenção |
| --- | --- | --- |
| enabled === false | Escuta desativada | Não orientar instalação |
| online === 0 e escuta habilitada | Listener ausente | Orientar reconciliação/instalação |
| online > 0, active === 0 | Listener conectado, aguardando | Não chamar de desconectado |
| captura ativa e mic === error | Microfone indisponível | Mostrar causa/diagnóstico |
| captura ativa e mic === silent | Sem sinal de áudio | Mostrar silêncio, não instalação |
| captura ativa e mic === ok | Escuta ativa | Mostrar modo/phrase existentes |

O texto exato pode seguir as traduções existentes, mas não pode atribuir uma
falha de captura a uma instalação ausente. Quando online === 0 e
enabled === true, a orientação de scripts/install-wake.ps1 deve aparecer
somente como ação de reconciliação, não como prova de que o instalador falhou.

## 3.3 Registro central de configurações

Deve existir uma única estrutura de metadados usada para montar/filtrar a
navegação e aplicar visibilidade. A estrutura deve ser tipada e não usar
any. Um formato mínimo é:

    type SettingsPlatform = "web" | "desktop" | "android" | "ios";

    type LiveState =
      | "stopped"
      | "starting"
      | "active"
      | "paused"
      | "reconnecting"
      | "stopping"
      | "error";

    type SettingsContext = {
      platform: SettingsPlatform;
      owner: boolean;
      liveState: LiveState;
      advanced: boolean;
      wakeEnabled: boolean;
      wakeOnline: boolean;
      wakeActive: boolean;
    };

    type SettingsVisibilityRule = {
      ownerOnly?: boolean;
      platforms?: SettingsPlatform[];
      requiresLive?: boolean;
      excludesLive?: boolean;
      requiresWake?: boolean;
      advanced?: boolean;
    };

    type SettingsSectionDefinition = {
      id: string;
      labelKey: string;
      groupId: string;
      panelId: string;
      rule?: SettingsVisibilityRule;
      order: number;
      ownerOnly?: boolean;
    };

Os nomes podem ser adaptados ao padrão já existente no projeto, mas a
semântica deve permanecer. A função de avaliação deve ser pura para poder ser
testada sem DOM:

    isSettingsSectionVisible(section, context) -> boolean

O registro deve ser a fonte de verdade da navegação. Regras específicas que
continuarem necessárias no HTML devem ser derivadas do mesmo metadata, não
duplicadas em vários if independentes.

## 3.4 Agrupamento visual

Os painéis existentes devem ser apresentados nos seguintes grupos de intenção,
sem alterar seus IDs persistidos ou de DOM:

| Grupo | Painéis existentes | Observações |
| --- | --- | --- |
| Essencial | geral, rota | Idioma, modelo, modo rápido e roteamento |
| Voz e Live | voz | Voz, Live, wake, áudio, ruído e speaker ID |
| Assistente e dados | assistente, fontes, dados | Preferências, fontes, contexto e dados |
| Automação e Framework | automacao, framework, tarefas | Preservar as regras owner-only atuais |
| Dispositivos e acesso | celular, dispositivos | Pareamento, segurança e dispositivos |
| Sistema | notif, uso, update | Notificações, uso e atualização |

Dentro de voz, os controles devem ser agrupados em subseções:

- Voz da resposta e comportamento de fala.
- Live e conversa contínua.
- Escuta do PC.
- Escuta mobile.
- Áudio avançado, ruído e identificação.

Configurações avançadas devem ficar em uma divulgação recolhida por padrão,
continuando acessíveis pela busca existente. Este trabalho não cria uma nova
preferência persistida para controlar a divulgação.

## 3.5 Visibilidade contextual

O registro deve considerar pelo menos:

- plataforma/shell atual;
- autorização owner existente;
- disponibilidade e estado do wake listener;
- estado nativo do Live;
- modo avançado da tela, se já existir no fluxo atual.

Regras:

- Controles exclusivos do PC não aparecem no shell nativo mobile.
- Controles mobile não devem ser apresentados como controles do PC.
- Painéis owner-only continuam protegidos pelo mesmo resultado de autorização
  usado hoje.
- Enquanto o Live estiver em starting, active, paused, reconnecting ou
  stopping, controles de wake que possam conflitar devem ser ocultados ou
  desabilitados visualmente.
- Os controles de Live continuam visíveis durante o Live.
- Quando o Live retornar a stopped, a tela deve restaurar a visibilidade
  normal sem recarregar ou alterar preferências.
- Esconder/desabilitar um controle nunca deve escrever uma nova preferência,
  liberar uma lease ou alterar ownership.
- O estado error do Live deve manter os controles disponíveis para
  recuperação, exibindo o erro já existente.

# 4. Fluxos de usuário

## 4.1 Listener instalado e aguardando lease

1. O listener inicia e autentica com o Hub.
2. O Hub envia online: 1, active: 0, connected: 0.
3. A interface mostra “conectado/aguardando” ou equivalente.
4. A interface não sugere install-wake.ps1 e não desabilita os seletores
   somente porque não há captura ativa.

## 4.2 Captura ativa com microfone saudável

1. O listener recebe a lease.
2. O Hub envia online: 1, active: 1, connected: 1, mic: ok.
3. A interface mostra o estado ativo e mantém os detalhes de modo/phrase.

## 4.3 Captura ativa sem microfone

1. O listener está online e tenta abrir o dispositivo.
2. O Hub envia o estado de microfone já normalizado como error ou silent.
3. A interface mostra a falha de áudio e a ação de diagnóstico apropriada.
4. A interface não transforma essa condição em “listener não instalado”.

## 4.4 Listener ausente

1. A escuta está habilitada.
2. Não há socket registrado.
3. A interface mostra listener ausente e ação de reconciliação.
4. Se a escuta estiver desabilitada, o estado é “desativada”, sem instrução
   de instalação.

## 4.5 Live em execução

1. O usuário abre/inicia o Live no shell nativo.
2. nativeLiveState passa por starting e chega a active.
3. Controles de wake conflitantes ficam ocultos/desabilitados; controles do
   Live continuam disponíveis.
4. Ao parar e retornar a stopped, a configuração volta ao estado normal.
5. Nenhuma preferência, lease ou ownership é alterada pela renderização.

## 4.6 Busca e permissões

1. O usuário pesquisa uma configuração pelo mecanismo existente.
2. A busca considera apenas seções visíveis no contexto atual.
3. Ao mudar para um usuário sem owner, painéis owner-only desaparecem da
   navegação e da busca sem apagar seu conteúdo.
4. Ao voltar ao contexto autorizado, os mesmos painéis reaparecem.

# 5. Contratos técnicos

## 5.1 WebSocket wake_state

Formato esperado, omitindo campos opcionais já existentes:

    {
      "t": "wake_state",
      "enabled": true,
      "ownership": {},
      "ownershipDevices": {},
      "listener": {
        "online": 1,
        "active": 0,
        "connected": 0,
        "wakeModel": "porcupine",
        "wakeMode": "continuous",
        "wakePhrase": "hey jarvis",
        "mic": "unknown"
      }
    }

Regras de compatibilidade:

- connected permanece no payload nesta entrega e continua numérico.
- online e active são aditivos; clientes antigos podem ignorá-los.
- A UI atualizada usa online/active e faz fallback para connected apenas
  quando os campos novos não existirem.
- O fallback não pode interpretar connected: 0 como ausência se um cliente
  novo recebeu online: 1.
- Não incluir áudio, transcrição, access token, refresh token, caminho de
  segredo ou conteúdo bruto de erro no payload.

## 5.2 Contexto da UI

O contexto consumido pelo registro deve ser derivado dos estados já existentes,
sem criar outro estado global concorrente:

- platform: derivado do shell/ambiente atual;
- owner: derivado da autorização existente;
- liveState: derivado de nativeLiveState;
- wakeEnabled: derivado de wake_state.enabled;
- wakeOnline: Number(listener.online ?? 0) > 0, com fallback compatível;
- wakeActive: Number(listener.active ?? listener.connected ?? 0) > 0;
- advanced: apenas se o modo já estiver disponível no fluxo atual; caso
  contrário, permanece falso e a seção avançada continua acessível pela busca.

# 6. Modelo de dados e persistência

Não há mudança de schema, banco, migration ou chave persistida nesta feature.

Os seguintes dados são somente derivados em memória:

- contagens online e active;
- contexto de plataforma/Live/owner;
- resultado de visibilidade;
- agrupamento e ordem da navegação.

As chaves de configuração e os IDs atualmente usados por E, pelos handlers de
save/load e pelos testes devem permanecer válidos. Se uma configuração antiga
ficar fora do grupo padrão, ela deve continuar disponível pela busca ou por
uma seção avançada visível conforme o contexto.

# 7. UI/UX e acessibilidade

- O estado do listener deve ser legível sem depender apenas de cor ou ícone.
- Mensagens de “ausente”, “aguardando”, “microfone com erro”, “silencioso” e
  “ativo” devem ter textos distintos.
- Controles desabilitados durante Live devem explicar brevemente o motivo,
  quando o componente já suporta hint/aria-description.
- A busca não deve retornar painel invisível por permissão ou plataforma.
- A ordem de foco deve acompanhar a ordem visual dos grupos.
- Não remover o acesso por teclado aos painéis avançados.
- Não alterar labels existentes sem necessidade de tradução; novas chaves de
  texto devem seguir o mecanismo de i18n atual.

# 8. Segurança e privacidade

- O evento wake_state continua protegido pelo fluxo de autenticação
  existente.
- Nenhuma regra de visibilidade pode substituir autorização no backend.
- Painéis owner-only não podem ficar acessíveis apenas porque foram agrupados.
- Logs de diagnóstico não devem registrar tokens, áudio, transcrições ou
  identificadores pessoais desnecessários.
- Mensagens de erro de microfone devem ser truncadas/normalizadas conforme o
  padrão já usado pelo listener.
- A refatoração de settings não deve mudar o escopo de dados que pode ser
  apagado, exportado ou visualizado.

# 9. Observabilidade e diagnóstico

O objetivo principal é corrigir a interpretação do estado; não é criar uma nova
telemetria. A implementação deve, contudo:

- permitir que o doctor continue distinguindo tarefa registrada, processo
  ativo e problema de áudio;
- manter a mensagem de instalação como ação de reconciliação quando realmente
  não houver listener online;
- não mascarar erros de PortAudio/Windows Audio como ausência do processo;
- preservar os logs locais existentes sem adicionar conteúdo sensível.

Se for necessário logar uma transição para depuração, usar somente os campos
derivados online, active, enabled e mic, sem payload bruto do socket.

# 10. Casos de borda e comportamento esperado

1. **Escuta desabilitada e zero sockets:** mostrar desativada; não sugerir
   instalação.
2. **Listener online sem lease:** mostrar conectado/aguardando; não mostrar
   desconectado.
3. **Listener online com microfone indisponível:** mostrar erro de áudio.
4. **Reconexão rápida:** uma sequência online 0 -> 1 -> 0 -> 1 não pode
   deixar a UI presa no estado antigo depois do último wake_state.
5. **Dois sockets autenticados:** online pode ser maior que 1; a UI deve
   continuar tratando qualquer valor positivo como online.
6. **Lease liberada antes do close:** active deve cair sem necessariamente
   cair online.
7. **Close antes da liberação da lease:** limpeza idempotente não pode deixar
   active positivo.
8. **Cliente antigo:** só lê connected; o payload continua válido e
   connected mantém a semântica legada de captura.
9. **Live em reconnecting ou stopping:** controles conflitantes continuam
   protegidos até o estado voltar a stopped.
10. **Busca com painel owner-only:** o resultado deve respeitar autorização,
    mesmo que o texto pesquisado corresponda ao label.
11. **Preferência persistida de painel oculto:** o valor não é apagado e volta
    a ser usado quando o contexto tornar o painel visível.
12. **Dados incompletos de listener:** ausência de online/active em payload
    antigo aciona fallback controlado; não lançar exceção nem inventar que o
    processo está online.

# 11. Critérios de aceite e cenários Gherkin

## 11.1 Critérios de aceite

- O status “listener desconectado” não aparece para um listener autenticado que
  esteja apenas aguardando a lease.
- Um erro de microfone é mostrado como erro/silêncio de áudio quando houver
  listener online/ativo, sem instrução enganosa de instalação.
- wake_state contém online e active, mantém connected compatível e
  passa pelos testes de contrato existentes.
- A navegação usa o registro central para os seis grupos definidos.
- Os 14 painéis existentes continuam representados e seus IDs persistidos não
  mudam.
- Owner-only, plataforma, wake e Live são aplicados pela mesma avaliação de
  contexto.
- Ativar/parar Live não grava preferências nem altera lease/ownership pela UI.
- Busca, foco e acesso a configurações avançadas continuam funcionando.
- Typecheck, testes direcionados, suite completa e doctor pós-instalação
  fornecem evidência de validação.

## 11.2 Cenários Gherkin

### Cenário 1 — listener autenticado aguardando captura

    Given a escuta está habilitada
    And um listener autenticado concluiu wake_hello
    And nenhum listener possui a lease de captura
    When o Hub publica wake_state
    Then listener.online deve ser 1
    And listener.active deve ser 0
    And a UI deve mostrar listener conectado ou aguardando
    And a UI não deve mostrar a instrução de instalar o listener

### Cenário 2 — microfone indisponível

    Given listener.online é maior que zero
    And a captura está ativa
    And o backend reporta mic como error
    When a UI renderiza o status de wake
    Then ela deve mostrar o diagnóstico de microfone
    And não deve afirmar que o listener não está instalado

### Cenário 3 — listener ausente com escuta habilitada

    Given wake_state.enabled é true
    And listener.online é zero
    When a UI renderiza o status de wake
    Then ela deve mostrar listener ausente
    And deve oferecer a ação de reconciliação conhecida

### Cenário 4 — escuta desabilitada

    Given wake_state.enabled é false
    And listener.online é zero
    When a UI renderiza o status de wake
    Then ela deve mostrar escuta desativada
    And não deve orientar a instalação do listener

### Cenário 5 — Live ativo

    Given nativeLiveState é active
    When o registro de configurações é avaliado
    Then os controles de wake conflitantes devem estar ocultos ou desabilitados
    And os controles de Live devem permanecer visíveis
    And nenhuma preferência persistida deve ser alterada

### Cenário 6 — usuário sem owner

    Given o usuário atual não tem a autorização owner
    When a navegação e a busca de configurações são renderizadas
    Then os painéis owner-only não devem aparecer
    And seus valores persistidos não devem ser apagados

### Cenário 7 — cliente antigo

    Given um cliente só lê listener.connected
    When ele recebe o novo payload wake_state
    Then o payload deve continuar parseável
    And connected deve continuar representando a captura ativa

# 12. Plano de implementação em baby steps

Cada passo deve manter o repositório compilável e evitar misturar refatoração
cosmética com mudança de contrato.

1. **Fixar o contrato por testes**
   - Atualizar apps/hub/src/wake-auth.e2e.test.ts para cobrir online,
     active, connected legado e os estados de microfone.
   - Criar testes unitários para o formatter de status e a avaliação pura de
     visibilidade, no pacote de testes já usado pelo Hub.
   - Não mudar produção neste passo.

2. **Adicionar os estados no Hub**
   - Alterar apps/hub/src/index.ts para derivar online de
     wakeRegisteredSockets e active de wakeClients.
   - Manter connected como alias legado de active.
   - Verificar close, release e broadcast para limpeza idempotente.

3. **Corrigir o status da conversa**
   - Alterar apps/hub/web/conversation.js para usar online para presença e
     active para captura.
   - Manter fallback para payload antigo.
   - Atualizar testes de conversation/device picker que assumem apenas
     connected.

4. **Corrigir o status geral do Hub**
   - Alterar apps/hub/web/app.js para priorizar disabled, absent, waiting,
     microphone e active conforme a tabela desta especificação.
   - Garantir que a instrução de instalação apareça somente no caso ausente
     habilitado.

5. **Introduzir o registro central**
   - Consolidar metadata de grupos, painéis e regras em uma estrutura tipada
     ou no módulo do frontend já responsável por settingsSectionMeta.
   - Fazer navegação, owner visibility e busca consumirem a mesma avaliação.
   - Preservar todos os IDs atuais.

6. **Aplicar agrupamento e contexto no HTML/UI**
   - Ajustar apps/hub/web/index.html para os seis grupos e subseções de voz.
   - Aplicar plataforma, owner, wake e Live sem alterar persistência.
   - Manter o shell nativo e a UI web coerentes com seus contextos.

7. **Documentar e validar**
   - Atualizar documentação de troubleshooting/configurações somente onde a
     semântica de listener exigir.
   - Re-ler os arquivos modificados integralmente.
   - Executar os checks da seção 12.1 e revisar referências cruzadas.

## 12.1 Matriz de verificação executável

| Evidência | Comando/check | Resultado esperado |
| --- | --- | --- |
| Tipos | npm run typecheck | exit 0 |
| Testes direcionados do Hub | node --env-file=scripts/test.env --import tsx --test apps/hub/src/wake-auth.e2e.test.ts apps/hub/src/voiceOwnership.test.ts | todos passam |
| Testes do projeto | npm test | todos passam |
| Gate do projeto | npm run check | typecheck e testes passam |
| Doctor de instalação | powershell -ExecutionPolicy Bypass -File scripts/jarvis-doctor.ps1 | tarefa/processo/Hub reportados separadamente |
| Busca de referências | rg "listener\\.connected|wakeRegisteredSockets|wakeClients|settingsSectionMeta|settingsOwnerVisibility" apps packages tests scripts docs | cada referência revisada |
| Compatibilidade visual | testes existentes de conversa/settings | status, owner, busca e dispositivos preservados |

## 12.2 Rollback

O rollback é somente de código: reverter os commits desta feature restaura o
payload e a UI anteriores. Não há migration, alteração de chave persistida ou
ação destrutiva de instalação a desfazer. As preferências salvas durante uma
versão nova continuam legíveis pela versão anterior porque os IDs e chaves não
mudam.
