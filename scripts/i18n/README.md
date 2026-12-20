# Tradução da interface (pt → en / es)

A interface é escrita em português direto no código. Em vez de trocar cada texto por uma chave,
um **catálogo** traduz o que aparece na tela:

- `apps/hub/web/i18n-catalog.js` — `{ "frase em pt": ["en", "es"] }`. Frases com partes variáveis
  usam lacunas `{0}`, `{1}`… (vindas de `${...}` ou de `'a'+x+'b'` no código).
- `apps/hub/web/i18n.js` — motor: no navegador observa o DOM (texto, `title`, `placeholder`,
  `aria-label`, `alt`, `alert/confirm/prompt`) e troca pelo idioma escolhido; no Node o Hub usa o
  mesmo motor (`apps/hub/src/i18nServer.ts`) para traduzir as notificações push de cada aparelho.
- Conteúdo de conversa (mensagens, texto das IAs, arquivos, terminal) **não** é traduzido: a lista
  está em `I18N_CONTENT` no `app.js`.
- O app desktop (Electron) e o nativo do celular têm tabelas próprias — não usam este catálogo.

## Escrevi texto novo e o teste `i18nCatalog.test.ts` falhou

```sh
node scripts/i18n/extract.mjs --missing   # lista as frases sem tradução
```

Acrescente cada frase ao catálogo com inglês e espanhol, mantendo as mesmas lacunas `{n}` e os
espaços do começo/fim. Para muitas frases de uma vez:

```sh
node scripts/i18n/extract.mjs                      # gera scripts/i18n/source.json
# traduza em scripts/i18n/work/out-<n>.json  ({ "pt": ["en", "es"] })
node scripts/i18n/check-chunk.mjs <n>              # valida o bloco contra work/in-<n>.json
node scripts/i18n/build-catalog.mjs                # junta tudo no i18n-catalog.js
```

`build-catalog` nunca sobrescreve uma tradução existente (use `--overwrite` para isso) e recusa par
que perde lacuna ou espaço.

## Para o texto traduzir bem

- Plural: escreva a frase inteira de cada caso (`n===1?'1 arquivo':`${n} arquivos``), não sufixo
  (`arquivo${n===1?'':'s'}`) — sufixo português não vira inglês/espanhol.
- Evite quebrar uma frase em pedaços separados por `<b>`/`<code>`: cada pedaço é traduzido sozinho.
- Texto que só vai para log não precisa (chamadas `console.*`/`log.*` são ignoradas).
