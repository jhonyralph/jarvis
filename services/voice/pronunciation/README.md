# Avaliador local de pronúncia (inglês americano) — fase E0

Prova de viabilidade. **Não está ligado ao Hub** nem a nenhum serviço: é uma sonda de linha de
comando para medir se dá para apontar, **localmente e em CPU**, erros de pronúncia fone a fone numa
frase lida em voz alta (texto-alvo conhecido). Nenhum áudio sai da máquina.

## Como funciona

1. **Referência (G2P):** espeak-ng `en-us` via `phonemizer` + `espeakng-loader` (o espeak vem dentro
   da wheel; nada é instalado no Windows). É o mesmo alfabeto de fones com que o modelo foi treinado.
   Pronúncias alternativas americanas do **CMUdict** (ex.: *want* com ɑ/ɔ, *hello* com ə/ɛ) contam como
   corretas.
2. **Reconhecedor de fones:** `facebook/wav2vec2-lv-60-espeak-cv-ft` (wav2vec2 CTC, ~1,2 GB).
3. **Nota (GOP por CTC):** para cada fone da frase, compara a verossimilhança CTC da frase com o
   fone esperado (ou uma variante aceitável: alofones americanos, flap, fusão cot/caught, r de coda
   omitido) contra a melhor hipótese de **erro**: troca por outro fone (inglês + fones típicos de
   quem fala português, como [x], [h], [i], [a]), omissão, vogal extra no fim da palavra ("bigue"),
   entre consoantes ("adivice") ou antes de s+consoante ("eschool"). Se o erro vence por mais de
   `--threshold` (padrão **1,5**), o fone é marcado e a hipótese vencedora diz o que foi "ouvido".
4. **Decodificação livre** (o que o modelo ouviu sem saber o texto) vai junto no JSON, só como
   diagnóstico.

## Instalação (venv isolado — nunca no Python do sistema)

O Python do sistema serve o STT/TTS ao vivo; trocar versões ali pode quebrar a voz.

```bash
python -m venv C:/Users/Jonathan/.jarvis/venvs/pron
PY=C:/Users/Jonathan/.jarvis/venvs/pron/Scripts/python.exe
uv pip install --python $PY torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
uv pip install --python $PY -r services/voice/pronunciation/requirements.txt
# baixar o modelo uma única vez (depois tudo roda offline):
HF_HOME=C:/Users/Jonathan/.jarvis/models/hf HF_HUB_OFFLINE=0 $PY -c \
  "from transformers import Wav2Vec2ForCTC as M; M.from_pretrained('facebook/wav2vec2-lv-60-espeak-cv-ft')"
```

`assessor.py` já define `HF_HOME=~/.jarvis/models/hf`, `HF_HUB_OFFLINE=1` e
`OPENBLAS_NUM_THREADS=1` (sem isso, só importar numpy/scipy reserva ~1,5 GB a mais de memória
comprometida nesta máquina de 28 threads).

## Como rodar

Sempre com `-X utf8` (o console do Windows não imprime IPA sem isso).

```bash
cd services/voice/pronunciation
$PY -X utf8 pron_probe.py --text "I think so." --wav minha_gravacao.wav
$PY -X utf8 pron_probe.py --list-devices                                 # ver microfones
$PY -X utf8 pron_probe.py --text "I think so." --record 5 --device 3     # grava 5 s e avalia
$PY -X utf8 pron_probe.py --bench --set dev       # banco sintético (ajuste)
$PY -X utf8 pron_probe.py --bench --set heldout   # banco sintético nunca usado para ajustar
$PY -X utf8 gen_bench.py                          # (re)gera os clipes do banco em ~/.jarvis/pron-bench
```

Opções: `--threshold` (nats; maior = menos alarmes e menos detecção), `--threads` (padrão 4),
`--model` (ex.: `facebook/wav2vec2-xlsr-53-espeak-cv-ft`), `--debug`, `--out arquivo.json`,
`--int8` (experimental: mais rápido, mas hoje usa MAIS memória porque quantiza na carga).

> **Microfone:** `--record` abre o microfone escolhido. O *wake listener* do Jarvis usa o microfone
> da máquina e o driver do G933 já travou ao abrir o mic (ver `JARVIS_WAKE_DEVICE`). Prefira gravar
> com qualquer gravador (WAV, qualquer taxa) e passar `--wav`, ou escolha outro `--device`.
> Gravações do `--record` vão para `~/.jarvis/pron-bench/recordings/`.

## Como ler o resultado

```json
{
 "sentence_score": 73.4,
 "words": [
  {"word": "three", "expected": "θ ɹ iː", "heard": "t ɹ iː", "score": 0.0, "ok": false,
   "free_decode": "t ɹ iː",
   "phones": [{"expected": "θ", "heard": "t", "score": 0.0, "error": "substitution",
               "category": "th", "llr": -8.19}, "..."],
   "insertions": []}
 ],
 "top_error": {"word": "three", "type": "substitution", "expected": "θ", "heard": "t",
               "category": "th", "hint_pt": "TH: ponha a ponta da língua entre os dentes..."}
}
```

- `score` (0–100) por fone = sigmoide do LLR (melhor variante aceitável − melhor erro). ~100 =
  claramente certo; < 50 = o erro é mais provável que o certo. A nota da palavra é a do pior fone;
  a da frase é a média das palavras.
- `error`: `substitution` (trocou), `deletion` (omitiu, `heard` = `∅`); vogal extra aparece em
  `insertions` (`heard` = vogal inserida, `position` = depois de qual fone / `antes`).
- `top_error`: o erro de maior impacto (força da evidência × peso da categoria: TH, ɪ/iː, H/R,
  vogal extra e consoante final pesam mais) com uma dica em português.
- `free_decode`: o que o modelo ouviu sem saber o texto. Se ele discorda muito do esperado em
  várias palavras, desconfie do áudio (ruído, texto errado, corte).

## Resultados medidos na E0 (TTS sintético, CPU, 4 threads, limiar 1,5)

| conjunto | clipes com erro | detecção (palavra) | detecção (fone certo) | clipes corretos | falso alarme (frase) | falso alarme (palavra) |
|---|---|---|---|---|---|---|
| dev (24 pares, vozes coral/onyx) | 46 | 82,6% | 80,4% | 48 | 4,2% | 1,2% |
| held-out (20 pares, vozes ash/sage) | 40 | 82,5% | 80,0% | 40 | 2,5% | 0,6% |

Latência morna: ~0,5–0,6 s por clipe de ~2 s (p95 0,67–0,92 s); processo novo do zero: ~7 s.
Memória: ~2,1 GB comprometidos, ~1,8 GB de working set. Disco: venv 1,06 GB + modelo 1,2 GB.

**Isto é TTS, não fala real com sotaque.** Os números servem para provar que o pipeline funciona,
não para prometer precisão com a voz do dono. A validação de verdade é a gravação abaixo.

## As 30 frases para o dono gravar (validação da E1)

Cada frase cobre sons-problema típicos de quem fala português do Brasil, contra o alvo americano.

| # | frase | o que testa |
|---|---|---|
| 1 | I think this is the third one. | TH surdo/sonoro (θ ð) |
| 2 | Thank you for the birthday gift. | θ, r de coda, -ft final |
| 3 | They thought about it together. | ð/θ, t final |
| 4 | My mother and father both live there. | ð no meio da palavra, θ final |
| 5 | There are three things on the table. | ð, θɹ, l silábico |
| 6 | Please sit in this seat. | ɪ x iː (sit/seat) |
| 7 | The sheep is on the ship. | iː x ɪ (sheep/ship) |
| 8 | Did you feel it or fill it? | iː x ɪ (feel/fill), l final |
| 9 | I live here, but I will leave soon. | ɪ x iː (live/leave) |
| 10 | Eat it, it is cheap. | iː/ɪ, flap americano |
| 11 | I like big dogs and black cats. | vogal extra no fim (bigue, blekie) |
| 12 | Good job, Bob! | vogal extra depois de d/b |
| 13 | She speaks Spanish at school. | vogal antes de s+consoante (eschool) |
| 14 | Stop at the next stop sign. | "estop", grupo -kst |
| 15 | I need some advice about the test. | vogal entre consoantes (adivice), -st |
| 16 | The red house is really hot. | R inicial x H (red, really, house, hot) |
| 17 | Harry ran home in the rain. | H x R |
| 18 | Right here, right now. | R inicial, r de coda |
| 19 | He read the whole report. | R inicial, H, l final |
| 20 | I walked home and cooked dinner. | -ed = t (walked, cooked) |
| 21 | He asked for a world map. | -ed, "world" (l + d finais) |
| 22 | I feel well, but I am cold. | L final (não vira "u") |
| 23 | The old man helped the child. | -ld, -lpt finais |
| 24 | That bad man has a black hat. | æ (não vira "é" nem "á") |
| 25 | I said the bed was bad. | ɛ x æ (bed/bad) |
| 26 | Look at the full moon. | ʊ x uː (full/fool) |
| 27 | The cup is under the bus. | ʌ |
| 28 | Take your time, the team is ready. | t antes de i (sem "tchi") |
| 29 | Water is better than butter. | flap americano, r final |
| 30 | I am in the room with my mom. | m/n finais (sem nasalizar a vogal) |

### Protocolo de gravação

1. Ambiente silencioso, microfone a ~20 cm, WAV (qualquer taxa), **uma frase por arquivo**, nome
   `NN_natural.wav` (ex.: `07_natural.wav`).
2. **Rodada A — natural:** as 30 frases do seu jeito normal, sem forçar.
3. **Rodada B — erro proposital** (é o que dá gabarito sem precisar de professor): pelo menos 10
   frases com um erro conhecido e anotado, ex.: 1 com "I sink", 7 com "sheep/ship" trocados,
   11 com "bigue", 13 com "eschool", 16 com "hed" para *red*, 20 com "walk" sem -ed. Nome
   `NN_erro_<descricao>.wav`.
4. **Rodada C — caprichada:** as mesmas 10 frases da rodada B ditas do jeito mais americano que
   conseguir (mede falso alarme na sua voz).
5. Opcional e muito útil: alguém fluente marca, nas gravações da rodada A, as palavras que soaram
   erradas. Sem isso, a rodada A só mostra o que o sistema aponta, não se está certo.

Rodar cada arquivo com `pron_probe.py --text "<frase>" --wav <arquivo> --out <arquivo>.json`.

## Limites conhecidos (E0)

- **Só TTS foi medido.** Sotaque real de brasileiro tem fones intermediários que o TTS não produz;
  a taxa real pode ser bem diferente (pra cima ou pra baixo).
- **r de coda omitido não é marcado**: o modelo omite o r final até em fala americana correta
  ("here" → `h iː`). Trocar o r final por [h]/[x] ("cah") continua coberto.
- **θ x f** é a confusão mais difícil para o modelo ("fink" não foi detectado no held-out).
- **ɪ x iː** às vezes passa com evidência fraca (*leave→live*), porque [i] curto é aceito como iː.
- Pares mal desenhados: *want it* sem t (p19) e *old man* sem d (h15) são reduções normais do
  inglês americano encadeado; p19 foi tirado da métrica, h15 ficou (held-out não é editado depois).
- Sotaque britânico (Piper en_GB) dispara mais alarmes no held-out (15% das frases), o que é
  esperado: o alvo é americano.
- Latência fria de ~7 s por processo: para uso real (E1) o modelo precisa ficar carregado num
  serviço, como o STT.
