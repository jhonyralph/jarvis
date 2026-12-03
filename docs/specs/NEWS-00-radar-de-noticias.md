---
feature_id: NEWS-00-radar-de-noticias
tldr: "Radar de notícias por tema: coleta de manhã, junta a mesma história de várias fontes, resume com cada frase apontando para o artigo, e entrega no 1º Hey Jarvis do dia, num aviso no celular e numa aba Notícias com histórico e links."
title: "Radar de notícias por tema"
owner: "Jonathan / Claude"
status: draft
risk_level: medium
stack: node + web + mobile(webview)
services_affected: [hub, web, mobile]
dependencies: [routines (packages/core/src/routines.ts), push (apps/hub/src/push.ts), VOZ-01 fila de fala]
schema_required: false
schema_dependencies: []
links:
  roadmap: "Pedido de 05/09/2026 (Radar de Notícias de IA, nunca cadastrado) ampliado em 02/12/2026 para vários temas"
  design: "Conversa de 2026-12-02 + pesquisa de mercado (ChatGPT Pulse, Gemini Daily Brief, Daily Listen, Alexa Flash Briefing, Particle, Ground News, Feedly Leo, estudo EBU/BBC)"
  adr: "N/A — decisões na seção 6"
approval_evidence: "Decisões do dono em 2026-12-02 (um relatório por tema; manhã; 1º Hey Jarvis com status + pergunta; aba + aviso; sempre com referências). Temas (5 + câmbio) e horário (coleta 08:00, aviso 08:30) confirmados no mesmo dia. N1 autorizada."
---

# Executable spec

## 0) Meta (TL;DR)

1. O dono cadastra **temas** (ex.: IA, economia, BH). Cada tema gera **um relatório próprio** por dia.
2. De madrugada o Hub **coleta** artigos (RSS de jornais + Google News por tema), **junta a mesma
   história** vinda de fontes diferentes e marca o que é **novo / atualizado / já visto**.
3. Uma IA escreve o resumo **ancorado**: cada frase cita o artigo de onde saiu; frase sem apoio no
   texto é descartada (cai para o título original).
4. Entrega: **1º "Hey Jarvis" do dia** (oferta curta → briefing de 3–5 min), **um aviso** no celular
   com os links, e a **aba "Notícias"** no Hub (histórico por tema, todas as fontes).
5. **Perguntas de acompanhamento** ("fala mais do item 2") respondem só com os artigos daquela
   história (e busca na web se faltar), sempre citando.

## 1) Contexto e objetivo

### 1.1 Origem (palavras do dono)

- 05/09/2026: "Quero configurar uma ação de ficar por dentro das notícias de ia de forma que eu possa
  saber as novidades e melhor decidir se faz sentido [...] incorporar para dentro do Jarvis." Diária,
  08:00, "Jarvis e push", fontes OpenAI/Anthropic/DeepMind/Hacker News, "Automação nativa do Jarvis".
  A IA parou sem cadastrar (risco do aviso ir para o aparelho errado) — ver N0 abaixo.
- 02/12/2026: "busca de notícias relacionados a assuntos diversos. Gostaria de ter um local para
  conseguir ter isso." Decisões: **um relatório por tema**; "Normalmente pela manhã [...] pode ser no
  primeiro comando do hey jarvis, ter opção de aba, notificação, além de ter um local para ler também
  e acompanhar. Tendo também as referências de onde achou caso eu queira saber mais e até te pedir
  mais informações."

### 1.2 Objetivo

Um lugar fixo e confiável para notícias dos temas do dono, que ele consome de manhã por voz ou
leitura, sempre com a fonte à mão e sem resumo inventado.

## 2) Estado atual (auditado em 2026-12-02)

- **Não existe** código, tela, configuração ou commit de notícias. O único RSS é o de **eventos de
  agenda** (`packages/core/src/open-event-sources.ts:927-951`, `createRssAtomEventSource`), que
  modela eventos, não manchetes — reaproveitável só o parser (`fast-xml-parser`).
- **Rotinas** existem (`packages/core/src/routines.ts`, `runRoutine` em `apps/hub/src/index.ts`) e
  rodam um prompt numa sessão "⏰ nome". Não servem de base para notícias estruturadas (saída é texto
  livre de sessão), mas o agendador e o aviso por push sim.
- **N0 (feito em 2026-12-02, sem commit, precisa reiniciar o Hub):** o aviso de uma rotina do dono ia
  só para o aparelho que a salvou (`rememberSessionNotificationTarget` gravava o login do aparelho) —
  agora abre para todos os aparelhos do dono (`routinePushTarget`). Rotina legada sem dono não roda e
  o agendador carimbava `lastRunAt` mesmo assim (falha invisível há 4 meses na rotina da Deel) — agora
  não carimba, avisa uma vez por subida e a tela mostra "Reativar" (`routineNeedsOwner`).
- **Memória semântica local está fora do ar nesta máquina:** `services/voice/embed_service.py` exige
  `sentence-transformers`, que não está instalado no Python do Hub. Logo, o agrupamento de histórias
  NÃO pode depender de embeddings locais na F1 (ver RN-N7).

## 3) Casos de uso

### UC-N1 — Cadastrar e ajustar temas
Na aba Notícias (dono): criar tema com nome, consultas (palavras-chave), fontes extras (URLs de RSS),
termos silenciados, idioma/região (padrão pt-BR/BR) e se entra no briefing falado. Editar, pausar,
remover. Também por voz/chat: "Jarvis, acompanha notícias de energia solar".

### UC-N2 — Relatório do dia por tema
Às `coletaHora` (padrão D-N2) o Hub gera um relatório por tema ativo: 3–5 histórias, cada uma com
título, 1–3 frases de resumo com marcas `[n]`, selo novo/atualizado, e a lista de fontes (veículo,
título, link, horário).

### UC-N3 — Briefing no 1º "Hey Jarvis" do dia
No primeiro "Hey Jarvis" do dia **depois** da coleta, o Jarvis atende o pedido feito e, ao final, dá o
**status** e **pergunta**: "Bom dia. Há novidades em IA (3) e economia (1); BH sem novidades. Quer que
eu traga?" Sim → briefing falado (1–2 histórias por tema, ≤5 min, fecha com "isso é tudo por hoje");
"só IA" → só aquele tema. Não → não oferece de novo nesse dia (continua na aba e no aviso). Sem nada
novo em nenhum tema → não pergunta. A qualquer hora: "Jarvis, notícias" / "notícias de IA".
(Confirmado pelo dono em 2026-12-02: "vale a pergunta e trazer o status de que há novidade e se é para
trazer elas.")

### UC-N4 — Aviso de manhã
Um único aviso (todos os temas) no celular quando os relatórios ficam prontos, respeitando horário de
silêncio; tocar abre a aba Notícias.

### UC-N5 — Ler e acompanhar
Aba Notícias: lista de temas → relatório do dia → histórico por data; cada história abre suas fontes;
"linha do tempo" de uma história que se repete em dias diferentes (atualizações).

### UC-N6 — Perguntar mais
Em qualquer história: "fala mais", "o que diz a fonte X", "por que isso importa para mim". A resposta
usa só os artigos da história (texto já coletado) e, se não bastar, busca na web — sempre citando.

### UC-N7 — Ensinar o radar
👍/👎 por história, "menos disso", "silenciar termo". Ajusta peso/termos do tema.

## 4) Regras de negócio

- **RN-N1 Ancoragem:** toda frase do resumo cita ≥1 artigo coletado. Uma checagem automática
  (segunda chamada barata) confirma que a frase é sustentada pelo texto citado; reprovada → a história
  mostra só o título original + fontes. Rótulo "resumo por IA" em todos os canais + botão "reportar erro".
- **RN-N2 Fonte sempre visível:** nenhuma história sem pelo menos um link real.
- **RN-N3 Um relatório por tema**, versionado por dia (`report_id = tema+data`).
- **RN-N4 Novo/atualizado/já visto:** história já entregue em dias anteriores só reaparece se tiver
  fato novo (marcada "atualizada", dizendo o que mudou); "já vista" é omitida.
- **RN-N5 Limites:** 3–5 histórias por tema no relatório; 1–2 por tema no briefing falado; briefing
  ≤5 min. Teto de artigos coletados por tema/dia (ex.: 60) e de bytes por feed (ex.: 2 MB).
- **RN-N6 Isolamento de fontes:** cada coletor falha sozinho (timeout curto, sem travar os outros);
  um tema sem nenhuma fonte disponível gera relatório "sem novidades / fontes indisponíveis", nunca
  inventa.
- **RN-N7 Agrupamento sem dependência quebrada:** F1 agrupa por URL canônica + similaridade de título
  (tokens normalizados) + confirmação pela IA dentro do tema. Embeddings (locais ou em nuvem) só numa
  fase posterior, se a F1 juntar mal.
- **RN-N8 Nada no event loop:** coleta/parse/limpeza assíncronos e com tamanhos limitados; nenhuma
  leitura síncrona de arquivo grande (lições INC-02/INC-03). Armazenamento em `~/.jarvis/news/`,
  com retenção (padrão 30 dias de artigos; relatórios 180 dias).
- **RN-N8b Só o dono** gerencia temas (mesmo padrão de `requireOwner` das rotinas); avisos abrem para
  todos os aparelhos do dono (mesma regra de `routinePushTarget`).
- **RN-N9 Fontes de dados (F1):** RSS de jornais (cadastro por tema) + Google News RSS de busca
  (`news.google.com/rss/search?q=…&hl=pt-BR&gl=BR&ceid=BR:pt-419`). O link do Google News vem
  codificado; a F1 guarda o link como veio (abre normalmente no navegador) + o nome do veículo
  (`<source>`), sem tentar decodificar. NewsAPI.org fica de fora (plano gratuito proíbe uso real);
  Bing News API foi aposentada (08/2025).

## 5) Riscos

- Google News RSS não tem termos oficiais nem garantia de formato → coletor isolado (RN-N6) e fontes
  diretas dos jornais como base.
- Resumo de IA errando o fato (estudo EBU/BBC: 45% das respostas de assistentes sobre notícias com
  problema significativo, sobretudo de fonte) → RN-N1.
- Paywall: texto completo indisponível → o resumo usa só título+descrição do feed e diz isso.
- Custo de IA por dia: N temas × (resumo + checagem). Medir na F1 e expor no painel de custo existente.

## 6) Decisões

Tomadas (2026-12-02): um relatório por tema; consumo pela manhã; canais = 1º Hey Jarvis + aba +
aviso; referências sempre; perguntas de acompanhamento.

Em aberto:
- **D-N1** Temas (dono, 2026-12-02: "IA no geral, Cloud, Tecnologia, Ferramentas [...] Segurança. Me
  ajude pensando no que eu trabalho normalmente"). Recorte proposto a partir do stack real dos projetos
  em `~/Workspace` (PriorityCustomer, SyNous-IA, agilizei, borabus, dnautto, vinna, jarvis) — a
  confirmar pelo dono; cada tema é editável na aba:
  1. **IA (modelos e agentes)** — lançamentos, preços, limites e descontinuações de Anthropic (Claude,
     Claude Code), OpenAI (GPT, Codex, Realtime/Live), Google (Gemini/Vertex AI); agentes e MCP; modelos
     abertos relevantes.
  2. **Cloud** — AWS primeiro e filtrado pelos serviços em uso (Lambda, DynamoDB, SQS/SNS, S3, Cognito,
     RDS, Step Functions, SES, Secrets Manager, IAM/Organizations, QLDB); Google Cloud (Vertex,
     Firestore, Speech/TTS); Vercel, Supabase, Cloudflare; Terraform e Serverless Framework; grandes
     incidentes.
  3. **Ferramentas (o seu stack)** — versões novas, mudanças que quebram e descontinuações de Node,
     TypeScript, Next.js/React, NestJS/Fastify, Python/FastAPI/Pydantic, Drizzle/Prisma/Sequelize,
     Postgres/Redis/Kafka/BullMQ, Playwright/Jest/Vitest, GitHub Actions, Claude Code/Codex CLI.
     Fonte principal: feeds de releases do GitHub (`/releases.atom`) dos projetos que você usa.
  4. **Segurança** — vulnerabilidades no seu stack (Next.js, Node, NestJS, FastAPI, pacotes npm/PyPI,
     GitHub Actions), boletins de segurança da AWS, ataques à cadeia de suprimentos, segurança de
     agentes de IA (prompt injection, MCP), falhas exploradas ativamente (CISA KEV).
  5. **Tecnologia (geral)** — movimentos das big techs, regulação de IA (Brasil e mundo), mercado de
     tecnologia no Brasil.
  6. **Câmbio** — dólar/real e o que mexe nele (incluído pelo dono em 2026-12-02; ligado à rotina
     "melhor dia para venda" da Deel).
  **Confirmado pelo dono em 2026-12-02:** os cinco temas + câmbio.
  Evolução possível (N3+): cruzar a lista de dependências reais dos projetos com bases de
  vulnerabilidade (OSV) — "saiu falha numa dependência que você usa" — em vez de só notícia genérica.
- **D-N2** Fechada em 2026-12-02: **coleta às 08:00, aviso às 08:30** (horário local do Hub).
- ~~I-N1~~ Fechada em 2026-12-02: status por tema + pergunta (ver UC-N3).

## 7) Plano em fases

- **N0 — rotinas confiáveis** (feito, sem commit; precisa reiniciar o Hub + tocar "Reativar" na rotina
  da Deel).
- **N1 — núcleo:** `packages/core/src/news/` (puro e testado: parse de feed, URL canônica, agrupamento,
  ranking, novo/atualizado, checagem de ancoragem sobre saída da IA) + `apps/hub/src/news.ts`
  (agenda, coleta assíncrona, armazenamento, resumo pela one-shot já usada pelo Hub) + protocolo
  `news_*` + aba Notícias (web; o app carrega a mesma tela).
  **Estado em 2026-12-03:** implementada e commitada; vale depois de reiniciar o Hub. Arquivos:
  `packages/core/src/news.ts` (arquivo único, não pasta) + testes e fixtures reais;
  `apps/hub/src/news.ts` (`NewsService`) + testes; `apps/hub/web/news.js` (aba, só o dono vê o botão);
  dados em `~/.jarvis/news/` (topics.json, config.json, stories.json, articles/AAAA-MM-DD.json,
  reports/AAAA-MM-DD/<tema>.json). Mudanças em relação ao plano, por evidência da coleta real:
  - **Triagem pela IA antes do resumo** (`buildTriagePrompt`/`applyTriage`) + campo **`focus`** por
    tema: sem ela o Câmbio trazia 4 manchetes do mesmo fechamento do dólar e dólar×dong vietnamita, e o
    Cloud só trazia notícia de mercado. Com ela: 1 história com 6 fontes no Câmbio, Segurança 100%
    relevante. Substitui, por ora, os embeddings de RN-N7.
  - Vagas garantidas na triagem para fontes diretas (feeds oficiais), teto de 15 artigos por fonte e
    filtro de pré-release (canary/alpha/beta/rc, PEP 440) nos feeds de releases do GitHub.
  - Chamadas de IA por tema: triagem + resumo + checagem (até 18/dia com 6 temas), pela one-shot de
    resumos do Hub (`summaryAgent`), prazo de 240 s cada.
  Pendências de qualidade observadas: notas de versão longas costumam ser reprovadas pela checagem e
  caem só para a manchete; a triagem às vezes junta dois fatos do mesmo fornecedor (Vercel).
- **N2 — entrega:** aviso de manhã (push existente) + oferta/briefing no 1º Hey Jarvis + comando
  "notícias [tema]" pela fila de fala (VOZ-01).
- **N3 — conversa e ajuste:** perguntas por história (contexto = artigos da história), 👍/👎,
  silenciar termo.

## 8) Validação

- Testes unitários do core (feeds reais salvos como fixtures, incluindo feed quebrado/gigante).
- Teste da ancoragem com resumo propositalmente inventado (tem que ser reprovado).
- UI validada no navegador com o padrão do projeto (servidor estático + FakeWebSocket), sem subir o Hub.
- Ponta a ponta: o dono, após reinício, recebe 1 relatório real por tema por 3 dias seguidos.

## 9) Fora de escopo

Notícias por e-mail; podcast gerado (áudio longo com duas vozes); leitura de conteúdo atrás de
paywall; recomendação por "tendências" sem tema cadastrado; detecção de viés por veículo.
