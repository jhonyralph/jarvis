# Jarvis — proposta de experiência contextual v4

Data: 03/12/2026
Status: proposta de produto, protótipo v4 validado e shell de cockpit híbrido integrado ao Hub;
refinamento visual v4.1 aplicado à barra, ao chat vazio e ao briefing contextual; integrações
externas novas continuam fora desta passagem.

## Resumo executivo

O Jarvis não deve começar perguntando apenas “o que você quer fazer?”. Quando o usuário diz
“Hey Jarvis”, ele já pode conhecer sinais autorizados de atenção: uma decisão bloqueando um
projeto, uma próxima agenda, um relatório de notícias pronto, uma tarefa concluída ou uma fonte
com problema. A primeira resposta deve transformar esses sinais em uma escolha pequena e útil:

> “Bom dia. Tenho uma reunião às 10h30, três novidades no Radar, duas decisões esperando e dois
> projetos ativos. Quer ver tudo em um minuto, só a agenda, só as notícias ou continuar no projeto?”

Essa pergunta não deve abrir um mural. Ela deve criar um **briefing de atenção**: uma superfície
visual curta, falada e clicável. Depois da escolha, o Jarvis entra em uma **superfície contextual**
adequada ao assunto — review de notícia, agenda, projeto ou decisão — e mantém ações iterativas no
mesmo lugar: aprofundar, comparar, resumir, ouvir, salvar no projeto, lembrar-me e abrir fontes.

A recomendação é uma experiência adaptativa com uma presença comum e dois ritmos:

1. **Presença / palco:** um núcleo visual sempre legível mostra o estado da conversa; um foco ocupa
   o centro; o próximo item e o contexto relacionado ficam pequenos e disponíveis.
2. **Foco / direção:** baixa densidade, voz primeiro, próximo item grande e acompanhamento das
   sessões. É o modo para dirigir, caminhar ou simplesmente não querer operar um painel.
3. **Mesa / workspace:** dashboard de atenção, evidências, projetos e uma IDE multi-painel. É o
   modo para investigar, decidir e construir.

O protótipo v4 em [jarvis-visualization-tour.html](./jarvis-visualization-tour.html) demonstra esse
contrato com dados fictícios. Ele é uma validação de fluxo e arquitetura visual, não uma promessa
de que cada conector mostrado já está ligado.

## 1. O problema real

O pedido parece ser “mostrar notícias, agenda e lembretes”. O problema de produto é mais amplo:

- o usuário precisa saber o que merece atenção sem abrir várias áreas;
- a fala precisa continuar útil enquanto uma execução longa acontece;
- uma pergunta sobre um assunto deve mudar o foco visual sem perder o contexto do dia;
- informação externa precisa vir com evidência, frescor e limites claros;
- tarefas, decisões, notificações e projetos precisam formar uma fila compreensível;
- a mesma experiência precisa servir tanto a um uso hands-free quanto a um uso de IDE;
- ações externas precisam ser propostas e confirmadas, não executadas porque o painel “parece
  inteligente”.

O dashboard, sozinho, não resolve isso. Uma grade fixa de cartões cria três problemas, e um
dashboard estático também falha no momento mais importante: quando o Jarvis está ouvindo ou
falando, a tela não pode parecer parada enquanto a voz acontece.

1. **Competição de atenção:** notícias, agenda, notificações e projetos disputam o mesmo primeiro
   plano.
2. **Falsa atualidade:** um cartão bonito pode parecer atual mesmo quando a fonte está stale,
   desconectada ou sem permissão.
3. **Quebra de conversa:** a pessoa pergunta “qual é minha próxima reunião?” e recebe uma tela
   geral, em vez de uma resposta focada com a próxima ação.
4. **Presença ausente:** não fica claro se o Jarvis está escutando, entendendo, falando ou
   aguardando uma escolha. Movimento decorativo não resolve isso; o movimento precisa representar
   um estado real da conversa.

Por isso o centro da proposta é uma sequência, não um layout:

```text
Hey Jarvis
    ↓
presença visual (escutando → entendendo → falando)
    ↓
briefing de atenção (pergunta curta + sinais visuais)
    ↓ escolha do usuário ou intenção falada
superfície contextual (agenda, notícia, projeto, decisão)
    ↓
ações iterativas no mesmo contexto
    ↓
resultado, acompanhamento, lembrete ou próxima decisão
```

## 2. Evidência disponível no próprio produto

Esta proposta parte do que já está especificado ou implementado no repositório:

| Evidência | O que ela sustenta | Consequência de design |
| --- | --- | --- |
| [`NEWS-00`](../specs/NEWS-00-radar-de-noticias.md) | Radar por tema, relatório diário, primeiro Hey Jarvis, push, histórico, referências e perguntas de acompanhamento | Notícia deve virar review ancorado em fontes; vídeo/imagem é contexto opcional, nunca substituto da origem |
| [`VOZ-00`](../specs/VOZ-00-voz-efetiva.md) e [`VOZ-01`](../specs/VOZ-01-voz-em-qualquer-lugar.md) | ACK rápido, estados de voz, interrupção, fila única, acompanhamento por sessão e níveis de verbosidade | A tela precisa mostrar “ouvindo / pensando / falando / aguardando você” e não depender só do áudio |
| [`TSK-10`](../specs/TSK-10-pending-decision-reaches-you.md) | Decisão pendente deve alcançar o usuário fora da sessão, ter marcador próprio e sobreviver a restart | Notificações devem ser triadas por “precisa de você”, não tratadas como inbox genérica |
| [`APC-05`, `APC-07`, `APC-08`](../specs/APC-05-queue-autoplay-policy.md) | Autoplay, aprovações e política efetiva podem ser allow/ask/reject com motivo | Toda ação de escrita, execução ou notificação proativa precisa indicar política e nível de controle |
| [`PAC`](./personal-assistant-context-breakdown.md) | Context Engine local-first, consentimento por finalidade, freshness, SourceRef, ActionPlan e ações idempotentes | Agenda e integrações entram como fontes/capacidades com permissão, frescor, erro e preview |
| [`BRW-IDE-00`](../specs/BRW-IDE-00-remote-browser-and-ide.md) e [`DSK-01-12`](../specs/DSK-01-12-desktop-design-mode.md) | Browser remoto, CodeMirror, code-server, terminal, preview e Design Mode; owner-only e auditados | A “IDE do Jarvis” deve orquestrar capacidades existentes, não fingir ser um editor novo sem contrato |
| Pesquisa da experiência de voz | Longas esperas, estados difíceis de encontrar e diferença entre áudio enviado e resultado entregue | A conversa precisa ser uma camada responsiva sobre execução durável; online não é sinônimo de concluído |

Essas evidências também impõem limites: agenda nativa/CalDAV é uma linha de integração prevista,
não deve ser apresentada no protótipo como conexão real; nem toda notícia terá vídeo; e o aceite de
voz ainda depende de aparelho real, ruído e medição acústica.

## 3. A experiência proposta

### 3.1 Entrada “Hey Jarvis”

O wake word abre a sessão `voice` e avalia apenas sinais autorizados e frescos. O primeiro turno
tem quatro partes:

1. confirmação curta de que ouviu;
2. resumo de disponibilidade e prioridade;
3. pergunta de escolha;
4. superfície visual correspondente, mesmo que a resposta seja falada.

Exemplo:

```text
Jarvis: Bom dia. Há uma reunião às 10h30, três novidades no Radar,
duas decisões esperando e dois projetos ativos.
Quer ver tudo em um minuto, só a agenda, só as notícias ou continuar no projeto?
```

Comandos mínimos e previsíveis:

- “tudo” / “me atualiza” → briefing curto, ordenado por impacto;
- “só agenda” / “minha próxima reunião” → foco em agenda;
- “notícias” / “o que mudou em IA?” → review do Radar;
- “lembretes” / “o que precisa de mim?” → caixa de atenção;
- “como estão os projetos?” → visão de projetos;
- “agora não” → registra a escolha de não interromper e não repete a oferta no mesmo ciclo.

Se não há sinais relevantes, Jarvis não fabrica um briefing. Ele responde curto e oferece uma
ação explícita. Se uma fonte está atrasada, a pergunta continua possível, mas a superfície exibe
“atualização atrasada” e não converte ausência de dados em “sem novidades”.

### 3.2 Panorama como palco de presença

O Panorama não deve ser uma parede de cards que espera o usuário descobrir onde olhar. Ele é um
palco de baixa latência: o Jarvis aparece, mostra em que estado está e desloca um único assunto para
o primeiro plano. A imagem de referência do núcleo circular inspira a linguagem visual, mas o
protótipo usa CSS/SVG e não depende de WebGL ou de uma biblioteca externa.

Composição proposta:

```text
┌ presença + estado da voz ────────────────────────────────────────────────┐
│        núcleo vivo       │  assunto em foco, fala e ação principal        │
│ escutando / falando      │  próximo item → contexto lateral pequeno       │
│                          │                                                  │
└──────────────────────────┴──────────────────────────────────────────────────┘
```

O palco tem quatro regras de hierarquia:

1. **A presença ocupa o centro quando o Jarvis fala.** Um halo, núcleo e onda visual mudam de
   ritmo, mas o texto “Estou falando” continua sendo a confirmação acessível. O movimento nunca
   pode ser a única indicação do estado.
2. **Um assunto por vez.** Agenda, Radar, Projeto e Decisão são itens de uma fila curta. O item
   atual cresce; o seguinte aparece ao lado; “Próximo” avança sem devolver a pessoa a um chat vazio.
3. **Contexto relacionado é uma projeção pequena.** Enquanto uma notícia está em foco, “agenda do
   dia”, “vídeo disponível” ou “projeto afetado” pode ficar como cartão lateral/absoluto. Ele não
   compete com a leitura e pode ser trazido para frente com uma ação explícita.
4. **Intenção ambígua mantém a presença, não inventa o foco.** Depois de “Hey Jarvis”, o estado
   começa em `listening`; só depois de reconhecer a intenção o palco escolhe Agenda, Radar ou
   outro assunto. Em dúvida, mostra opções e pergunta.

Estados visuais e semântica de movimento:

| Estado de voz | O que o usuário entende | Tratamento visual | Cor de apoio |
| --- | --- | --- | --- |
| `idle` | Jarvis está disponível | órbita lenta, brilho baixo | ciano calmo |
| `listening` | pode falar agora | anéis respiram e onda acompanha entrada | ciano/turquesa |
| `thinking` | a intenção está sendo organizada | órbita mais rápida, sem fingir progresso numérico | âmbar |
| `speaking` | a resposta está sendo entregue | foco central, halo e onda de fala | violeta/azul |
| `waiting_user` | a informação acabou; falta decisão | pulso de atenção, ações ficam maiores | âmbar quente |
| `error` / `offline` | há uma limitação real | movimento para, motivo e recuperação aparecem | vermelho/cinza |

O estado precisa vir do protocolo de voz e da fila da sessão, não de um temporizador otimista da
interface. `speaking` só termina quando a entrega de áudio terminar; `waiting_user` não significa
“tarefa concluída”. Para evitar fadiga e custo de renderização:

- a primeira implementação usa transformações e opacidade em CSS, sem vídeo ou WebGL permanente;
- `prefers-reduced-motion` reduz o palco a mudança de cor, forma e texto, sem rotação contínua;
- cor sempre vem acompanhada de texto, ícone ou estado anunciável por leitor de tela;
- nenhuma animação promete frescor, confiança ou conclusão por si só;
- só o item em foco pode pulsar; notificações secundárias não competem com a fala;
- se o microfone/saída estiver indisponível, a presença muda para uma degradação explícita e oferece
  texto ou recuperação.

Contrato visual proposto, a ser ligado ao contrato de superfície na implementação:

```ts
interface JarvisPresenceModel {
  voiceState: "idle" | "listening" | "thinking" | "speaking" | "waiting_user" | "error";
  focusId?: string;
  nextFocusId?: string;
  contextProjection?: { kind: string; title: string; reason: string; actionId: string };
  motion: "calm" | "pulse" | "orbit" | "wave" | "attention" | "stopped";
}
```

Esse é um contrato de produto, não uma API existente. Ele deixa explícita a separação entre estado
da voz, conteúdo focado, contexto lateral e comportamento visual. O protótipo v4 permite simular os
cinco estados principais e clicar em cada item da fila para testar essa transição.

Na versão v4, o tour também demonstra a operação contínua: centro de Sessões com busca/filtros e
detalhe, centro de Atividade com estados/fila/eventos, preferências de escala/densidade/movimento,
barra recolhível e modo de tela inteira. A produção usa a mesma ideia com as fontes existentes do
Hub, sem duplicar o estado de sessões ou trabalhos.

O shell integrado recebeu um refinamento v4.1 transversal: a barra lateral agora comunica presença,
separa comando de histórico e mantém um cartão de foco recuperável; o chat vazio orienta a primeira
ação sem parecer uma tela quebrada; e o cockpit apresenta um briefing clicável de Agora, Agenda,
Radar e Decisões. Escala de texto e redução de movimento passaram a valer para o Hub inteiro, não
apenas para o cockpit.

### 3.3 Briefing de atenção

O briefing é uma superfície transitória da tela Panorama, não mais um item permanente na barra.
Ele mostra no máximo quatro grupos, cada um com contagem, motivo, frescor e uma ação:

- **Agora:** próxima agenda, alerta de prazo ou decisão que bloqueia trabalho;
- **Radar:** novidades agrupadas por tema, com fonte e opção de review;
- **Projetos:** execuções ativas, aguardando você, concluídas ou interrompidas;
- **Lembretes / caixa:** pendências pessoais, aprovações e notificações recuperáveis.

Os cartões não têm o mesmo peso. “Precisa de você” é uma categoria de atenção; “informativo” não
deve parecer uma urgência. A ordenação deve usar impacto, prazo e dependência — não somente a hora
em que o item chegou.

### 3.4 Superfície contextual

Depois da escolha, uma única superfície ocupa o foco e as relações úteis ficam como laterais ou
links secundários. O contexto muda conforme a pergunta:

| Pergunta | Foco visual | Contexto auxiliar |
| --- | --- | --- |
| “Qual é minha próxima reunião?” | cartão da próxima reunião, contagem regressiva, horário/timezone, local e ações | projeto relacionado, preparação disponível, próxima agenda |
| “O que aconteceu nas notícias de IA?” | review assistido com mídia, síntese, mudanças, incertezas e fontes | agenda do dia e projeto que pode ser afetado |
| “Como estão meus projetos?” | fila/bordas de projetos por estado e próxima ação | decisões, sessões, notificações e última atualização |
| “O que precisa de mim?” | caixa triada por decisão, alerta, conclusão e informativo | origem, impacto, expiração e ação segura |
| “Abra o projeto e veja o problema” | workspace/IDE com arquivo, diff, terminal, preview e agente | estado do run, política e aprovação pendente |

O princípio é **um foco por vez, relações disponíveis sob demanda**. A agenda lateral durante uma
notícia faz sentido quando a reunião é próxima ou quando a notícia tem relação com um projeto; não
deve ser um calendário inteiro espremido ao lado de tudo.

### 3.5 Review assistido de notícia

O Radar já define ancoragem por frase e fontes sempre visíveis. A evolução visual é transformar o
relatório em uma leitura guiada:

1. **O que é:** uma frase curta e neutra;
2. **O que mudou:** diferença em relação ao último relatório;
3. **Por que importa:** impacto possível para o usuário/projeto, identificado como interpretação;
4. **O que não está provado:** paywall, fonte atrasada, conflito ou ausência de evidência;
5. **Mídia:** imagem, vídeo, trecho ou transcrição somente quando a fonte oferecer;
6. **Fontes:** cada afirmação abre o artigo correspondente, com veículo, horário e frescor.

Controles iterativos, sempre visíveis no mesmo review:

- ouvir 30 segundos;
- aprofundar esta história;
- comparar fontes;
- mostrar o contraponto;
- salvar no projeto ativo;
- lembrar-me depois;
- abrir todas as fontes.

“Salvar” e “lembrar” geram um preview/confirmam a ação conforme a política. “Abrir fonte” e
“aprofundar” são leituras; não precisam interromper o contexto. Se não houver vídeo, a área vira
imagem/título/transcrição ou desaparece com uma explicação curta — nunca um player vazio.

### 3.6 Agenda e lembretes

Agenda deve começar em leitura e disponibilidade, respeitando o modelo do PAC:

- fonte e última sincronização visíveis;
- busy/free como padrão;
- detalhes de título, participantes e local apenas com consentimento;
- timezone, recorrência e all-day tratados explicitamente;
- estado `fresh`, `stale`, `negado`, `offline` ou `expirado` visível;
- criação/alteração de compromisso com preview, idempotência e confirmação.

O cartão “próxima reunião” precisa oferecer uma decisão prática: ouvir os detalhes, abrir o projeto
relacionado, criar um lembrete, preparar uma pauta ou ignorar até a janela seguinte. Isso dá valor
ao contexto sem transformar o Jarvis em um calendário paralelo.

### 3.7 Notificações que pedem contexto

A caixa de notificações tem quatro classes:

1. **Precisa de você:** decisão, permissão ou aprovação que bloqueia algo;
2. **Alerta:** fonte indisponível, falha, prazo ou estado degradado;
3. **Concluído:** trabalho finalizado e recuperável;
4. **Informativo:** atualização sem ação necessária.

Cada item mostra origem, projeto/sessão, idade, frescor, consequência de ignorar e ação possível.
Notificação transitória nunca é a única cópia: o item permanece na caixa enquanto a decisão estiver
pendente. A entrega em vários aparelhos segue a identidade do usuário, não o `localStorage` de um
aparelho.

### 3.8 Modo Foco / direção

O modo Foco não é um dashboard miniaturizado. Ele deve ter:

- uma mensagem ou estado grande;
- “quem está falando” e “qual sessão está ativa”;
- próximo item da fila de projetos;
- controles grandes: ouvir, pausar fala, cancelar tarefa, próxima;
- uma linha de progresso e o último evento significativo;
- leitura visual equivalente à fala, mas sem tabelas densas.

O contrato de VOZ-01 já separa fila por sessão, janela de resposta, prioridade e verbosidade. A UI
precisa tornar essas regras legíveis. “Parar áudio”, “cancelar tarefa” e “encerrar voz” continuam
sendo ações diferentes.

### 3.9 Modo Mesa / IDE

O modo Mesa reúne o que já existe em uma composição de trabalho. Ele não substitui o code-server
nem reimplementa o browser remoto; funciona como um workspace shell:

```text
┌─ Projeto / máquina / branch / estado / política ──────────────────────────┐
│ Explorer │ Editor / diff / design feedback │ Agente / contexto / preview   │
│          │                                │ aprovação / fontes             │
├──────────┴────────────────────────────────┴─────────────────────────────────┤
│ Terminal · tarefas · problemas · saída · fila                               │
└─────────────────────────────────────────────────────────────────────────────┘
```

Responsabilidade de cada região:

- **Explorer:** árvore, busca e arquivos recentes do worktree;
- **Editor:** CodeMirror para edição leve, diff e conflito de escrita;
- **Agente:** contexto da sessão, arquivos usados, decisão pendente, política efetiva e ações;
- **Preview:** browser remoto/Design Mode quando houver capacidade;
- **Rodapé:** terminal, tarefas, processos, problemas e logs de execução;
- **Topo:** máquina, worktree, branch, estado (`rascunho`, `rodando`, `aguardando aprovação`,
  `falhou`, `concluído`) e controles de execução.

O code-server continua podendo abrir em tela própria, como a especificação BRW-IDE-00 decidiu,
porque atalhos e webviews brigariam com um iframe. O shell do Jarvis deve oferecer o contexto e o
handoff; não prometer que o painel interno é o VS Code completo.

## 4. Arquitetura da informação

### Barra lateral proposta

```text
JARVIS / status do Hub / contexto atual

ACOMPANHAR
  Panorama       o que merece atenção
  Foco           acompanhar voz e execução
  Agenda         próxima janela do dia

INVESTIGAR
  Radar          notícias com evidência
  Notificações   decisões, alertas e resultados

CONSTRUIR
  Projetos       intenção e andamento
  IDE            código, terminal e preview

OPERAR
  Sessões        histórico, busca e filtros
  Atividade      trabalhos, fila e eventos ao vivo

inferior: Cockpit · Buscar em tudo · Nova sessão · Conexões · proprietário
```

O histórico permanece disponível na busca, no centro de Sessões e no contexto da sessão, sem
disputar o primeiro plano do palco. A barra usa agrupamento, subtítulo curto, badge somente quando
existe algo acionável e `aria-label` explícito. No mobile, vira uma faixa horizontal rolável com um
modo ativo; não deve comprimir rótulos em uma coluna estreita. O shell de produção v4 deixa o
cockpit abrir/fechar sem abandonar o chat e oferece a barra compacta como preferência visual.

### Modelo de superfície

Uma superfície visual futura deve poder ser renderizada a partir de um contrato comum:

```ts
interface JarvisFocusSurface {
  id: string;
  kind: "briefing" | "agenda" | "news-review" | "project" | "inbox" | "workspace";
  title: string;
  spokenSummary?: string;
  status: "ready" | "working" | "waiting_user" | "stale" | "partial" | "error";
  freshness?: "live" | "fresh" | "stale" | "unknown";
  sourceRefs: SourceRef[];
  related: Array<{ kind: string; id: string; reason: string }>;
  actions: Array<{
    id: string;
    label: string;
    risk: "read" | "local_reversible" | "external_reversible" | "consequential";
    requiresConfirmation: boolean;
    expiresAt?: number;
  }>;
}
```

O nome é proposta; o ponto importante é a separação entre conteúdo, estado, fonte, relações e
ações. O cliente não deve deduzir frescor ou permissão a partir de texto produzido por IA.

## 5. Contrato da interação iterativa

O usuário não deve voltar ao “chat vazio” depois de cada clique. A superfície permanece com um
`focusId` e recebe eventos de atualização:

```text
entrada (voz/texto/clique)
  → intent + slots
  → Context Engine coleta fontes permitidas
  → ranking determinístico + explicação
  → superfície focada
  → ação explícita
  → preview / confirmação se necessário
  → resultado auditado
  → superfície atualizada + fala curta
```

Exemplo: “essa notícia tem relação com o Jarvis?” abre o review; “sim, salve no projeto” mantém o
review, mostra o alvo e pede confirmação se a política exigir; depois do sucesso, adiciona um
vínculo visível ao projeto. “Aprofunda” não cria uma nova sessão silenciosamente; usa o mesmo
contexto da história e cita as fontes permitidas.

## 6. Integrações e honestidade de estado

O menu de Conexões deve ser um centro de capacidades, não uma galeria de logos. Cada fonte mostra:

- finalidade concedida;
- capacidades (`ler agenda`, `ler busy/free`, `criar compromisso`, `ler notícias`, `media preview`);
- estado da conexão;
- última sincronização e frescor;
- custo/localidade (`local`, `gratuita`, `externa opcional`);
- botão testar, pausar, revogar e explicar;
- degradação prevista quando estiver offline.

Primeiro mapa de capacidades baseado no repositório:

| Capacidade | Base real / planejada | Estado visual no protótipo |
| --- | --- | --- |
| Projetos, sessões e execução | Hub, histórico, filas, work/background jobs | conectado |
| Cockpit de presença, Sessões e Atividade | shell do Hub + estado de voz + fontes existentes | integrado ao Hub; dados reais do cliente |
| Radar de notícias | NEWS-00/N1: temas, fontes, relatórios e ancoragem | conectado / dados de demonstração |
| Agenda do dispositivo | PAC-10 | disponível mediante consentimento |
| Agenda CalDAV | PAC-11 | disponível mediante configuração |
| Decisões e aprovações | TSK-10, APC-07 | conectado |
| Browser/preview/design | BRW-IDE-00, DSK-01-12 | owner-only / feature-detect |
| Lembretes externos, e-mail e serviços arbitrários | não são garantidos por este protótipo | não conectado |

Assim o usuário entende o que está pronto, o que é proposta e o que depende de permissão. Um
cartão de agenda sem fonte ou um vídeo sem origem quebraria a confiança da experiência.

## 7. Alternativas avaliadas

| Caminho | Vantagem | Consequência ruim | Decisão |
| --- | --- | --- | --- |
| A. Chat-first puro | menor mudança de layout | o usuário precisa perguntar por cada área; não resolve briefing nem orientação diária | base de conversa permanece, mas não é a casca principal |
| B. Dashboard fixo com tudo | sensação imediata de “central” | excesso de cartões, dados stale e competição entre agenda/notícia/projeto | rejeitado como experiência única |
| C. Superfícies adaptativas + presença CSS/SVG + Foco/Mesa | conversa, voz, evidência e IDE cabem no mesmo produto; o palco reage sem depender de WebGL | exige contrato de superfície, roteamento de intenção e estados de fonte; ainda precisa validar se a animação ajuda | **recomendado para a Fase 0/1** |
| D. Avatar 3D/WebGL permanente | presença expressiva, exploração visual e potencial para estados ricos | custo de GPU, acessibilidade, performance mobile, dependência de asset/animação e risco de virar mascote sem informação | explorar só depois de medir o benefício de C |

O custo principal de C é de integração, não de estética. A alternativa B seria mais rápida de
desenhar, mas deixaria o problema de decisão para o usuário. D pode ser uma evolução da presença,
mas é uma decisão de produto e performance; Three.js deve entrar quando houver uma hipótese testável
(por exemplo, melhorar compreensão de estado ou retenção do foco), não apenas porque a cena é bonita.

## 8. Roadmap de implementação

### Fase 0 — validar o contrato visual (protótipo v4 + shell integrado)

- palco de presença com estados `idle`, `listening`, `thinking`, `speaking` e `waiting_user`;
- controles de simulação para validar ritmo, cor, legenda e redução de movimento;
- fila curta com Agenda, Radar, Projeto e Decisão; item atual grande, próximo item lateral e
  “Trazer para frente” explícito;
- briefing de atenção no primeiro Hey Jarvis;
- seleção “tudo / agenda / notícias / projetos / agora não”;
- review assistido com mídia opcional, evidência e controles iterativos;
- agenda de demonstração e caixa de notificações;
- Foco de baixa densidade;
- workspace/IDE visual com editor, terminal, agente, diff e preview;
- centro de Sessões com busca, filtros, contagem e detalhe recuperável;
- centro de Atividade com execução, fila, estados e eventos sem remover o painel Trabalhos;
- preferências de escala, densidade, movimento, barra recolhível e tela inteira;
- barra lateral orientada a intenção, com presença e foco recuperável;
- estado vazio do chat com orientação inicial e briefing contextual no cockpit;
- escala de texto e movimento reduzido aplicados globalmente às superfícies do Hub;
- Conexões com estados honestos;
- tour guiado v4 e auditoria desktop/mobile;
- abertura reversível do cockpit real usando sessões, trabalhos e estado de voz já existentes.

**Fora desta fase:** mudança em API, autenticação de agenda, envio de push real, execução de
ações externas, Three.js/WebGL e integrações novas de notícias, agenda ou lembretes.

### Fase 1 — shell de atenção usando dados já disponíveis

- contrato de `JarvisFocusSurface` no core/protocol;
- substituir gradualmente os dados fictícios do tour pelas superfícies de contexto do Hub, mantendo
  o cockpit como casca e os painéis atuais como destinos de trabalho;
- Panorama alimentado por projetos, decisões, notícias e estados existentes;
- router de intenções para `notícias`, `agenda`, `projetos`, `pendências` e `workspace`;
- atualização incremental da superfície durante trabalho;
- métricas locais: tempo até ACK, tempo até superfície, item aberto/dispensado e recuperação.

### Fase 2 — agenda e lembretes por fonte

- PAC-10 (agenda nativa busy/free) antes de detalhes;
- PAC-11 (CalDAV somente leitura) com `secretRef`, TTL e revogação;
- próximo compromisso com timezone/frescor/consentimento;
- lembrete com preview e idempotência;
- validação de offline, stale, permissão negada, recorrência e reinício.

### Fase 3 — Radar visual e acompanhamento

- mídia por capacidade da fonte: imagem, vídeo, trecho, transcript ou fallback textual;
- linha do tempo de uma história que muda em dias diferentes;
- ações “comparar”, “salvar” e “lembrar” sob política;
- entrega em voz e texto, com fila única e barge-in;
- revisão humana do risco de resumo sem fonte.

### Fase 4 — Mesa/IDE integrada

- workspace shell ligado ao file panel, CodeMirror, terminal, árvore, work panel e Design Mode;
- estado de run/approval/diff/conflict visível;
- handoff para code-server em aba própria quando a tarefa exigir VS Code completo;
- contexto do projeto e da sessão preservado no retorno;
- testes owner-only, máquina offline, conflito de arquivo e preview indisponível.

### Fase 5 — proatividade controlada

- primeiro Hey Jarvis do dia com briefing de notícias e agenda quando houver dados;
- notificações deduplicadas, quiet hours, cooldown e “não me avise desta categoria”;
- acompanhamento por sessão e verbosidade essencial;
- vários aparelhos apenas depois de fila central, identidade e arbitragem validadas em hardware.

## 9. Critérios de aceite do produto

1. Depois de “Hey Jarvis”, o palco mostra `listening`; durante a resposta mostra `speaking`; ao
   terminar uma pergunta ou resposta, mostra `waiting_user` quando depender de uma escolha. Cada
   estado tem texto equivalente e não depende apenas de cor ou movimento.
2. Com quatro sinais disponíveis, “Hey Jarvis” fala um resumo curto, mostra a mesma informação e
   pergunta uma escolha. O usuário consegue escolher “só agenda” por voz ou toque.
3. “Minha próxima reunião” abre uma superfície de agenda; se a fonte estiver stale, isso aparece
   antes do horário ser tratado como fato atual.
4. “O que mudou nas notícias de IA?” abre um review com resumo, mudança, incerteza, fonte por
   afirmação e fallback quando não há mídia.
5. Em uma notícia, “aprofundar”, “comparar”, “salvar no projeto” e “lembrar-me” preservam o foco;
   escrita/ação externa exige preview e confirmação segundo a política.
6. Uma decisão pendente aparece fora da sessão, fica recuperável após restart e some de todos os
   aparelhos quando resolvida.
7. O modo Foco permite acompanhar pelo próximo evento significativo sem exigir leitura de uma
   grade densa.
8. O modo IDE mostra claramente editor, terminal, agente, diff, preview e aprovação; quando a
   capacidade não existe, a UI explica e não cria um painel quebrado.
9. Desktop 1440×900 e mobile 390×844 não têm clipping, overflow horizontal, texto truncado de
   forma destrutiva ou controles inacessíveis; `prefers-reduced-motion` continua respeitado.
10. Estados de carregando, vazio, parcial, offline, negado, stale, expirado e erro recuperável têm
   tratamento visual próprio.
11. Nenhuma mensagem de “concluído” é usada para significar “aguardando decisão”, e nenhum número
    de fonte/frescor é fabricado pela UI.

## 10. Métricas para não confundir aparência com qualidade

Para a fase de produto, medir localmente:

- tempo do fim da fala ao ACK;
- tempo do ACK à primeira superfície visível;
- porcentagem de briefings aceitos, dispensados e repetidos;
- tempo até encontrar a próxima reunião, uma notícia e uma decisão;
- taxa de ações que terminam em preview confirmado, cancelado ou expirado;
- notificações por aparelho/dia e silenciamento por categoria;
- zero pedidos aceitos perdidos, zero duplicação de ação e zero vazamento entre principals;
- sucesso em cinco jornadas: status simples, delegação longa, correção no meio, consulta de outro
  projeto e retomada após queda.

Metas numéricas de latência e sucesso devem ser confirmadas com aparelho real; não serão inferidas
do protótipo HTML nem de testes sintéticos.

## 11. Riscos e decisões em aberto

- **Agenda real:** decidir qual primeira fonte será exercitada no dispositivo; a proposta mantém
  busy/free como default para reduzir exposição.
- **Mídia de notícia:** não assumir que todo feed tem vídeo; a experiência precisa ser boa com
  texto e imagem apenas.
- **Roteamento de intenção:** “lembrete” pode significar uma pendência do Hub ou uma integração
  externa; se houver ambiguidade, perguntar em vez de escolher silenciosamente.
- **IDE em tela única:** o code-server continua sendo uma aba própria pela decisão BRW-IDE-00; o
  workspace shell deve orquestrar, não mascarar essa fronteira.
- **Proatividade:** briefing pode virar ruído; quiet hours, `agora não`, cooldown e respeito à
  fila de fala são requisitos, não acabamento.
- **Privacidade:** conexões e localização precisam de consentimento, revogação, retenção e estado
  de fonte; o visual não deve esconder esses limites.

## Próxima validação recomendada

Usar o tour v4 e o cockpit real para executar, nesta ordem: simular escutando, entendendo e falando;
escolher agenda; avançar para Radar; trazer o Radar para frente; usar duas ações iterativas;
consultar notificações; abrir a IDE; filtrar sessões; acompanhar uma atividade; alterar escala e
movimento; voltar ao chat e confirmar que o estado continua preservado. O critério não é “ficou
bonito”; é verificar se a pessoa sabe em que estado o Jarvis está, qual item está em foco, por que
um contexto lateral apareceu e qual é o próximo passo sem procurar em várias telas. A validação
deve incluir pelo menos um teste com `prefers-reduced-motion`, uma viewport mobile e um cenário de
intenção ambígua.
