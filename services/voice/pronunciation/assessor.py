"""Avaliador LOCAL de pronúncia em inglês americano (fase E0 — prova de viabilidade).

Pipeline (tudo offline, CPU):
  1. G2P de referência: espeak-ng en-us via `phonemizer` + `espeakng-loader` (DLL + dados do espeak
     vêm dentro da wheel
     nada instalado no sistema). É o MESMO conjunto de fones com que os modelos
     wav2vec2 "espeak-cv-ft" foram treinados, então referência e reconhecedor falam a mesma língua.
  2. Reconhecedor de fones: wav2vec2 CTC (`facebook/wav2vec2-lv-60-espeak-cv-ft` por padrão).
  3. Pontuação: GOP por teste de hipóteses CTC sem alinhamento forçado (ideia do "CTC-based GOP",
     arXiv 2507.16838): para cada fone da referência compara a verossimilhança CTC da frase com o
     fone canônico (ou uma variante ACEITÁVEL: alofone/sotaque americano) contra a melhor variante
     de ERRO (substituição por outro fone, omissão, ou vogal epentética inserida). LLR < -limiar
     => erro, e a variante vencedora diz o que foi "ouvido".
  4. Diagnóstico extra: decodificação livre (greedy CTC) alinhada à referência, só para exibição
     e como método de comparação no banco de teste.

Não é um módulo do Hub ainda: é código de prova (E0). Ver README.md desta pasta.
"""
from __future__ import annotations

import os

# ANTES de importar numpy/scipy/torch: o OpenBLAS do numpy/scipy reserva memória comprometida por
# thread (medido aqui: ~1,5 GB a mais com o padrão de 28 threads). A matemática pesada é do torch.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import math
import re
import time
from dataclasses import dataclass
from pathlib import Path

JARVIS_HOME = Path(os.environ.get("JARVIS_HOME", Path.home() / ".jarvis"))
os.environ.setdefault("HF_HOME", str(JARVIS_HOME / "models" / "hf"))
# Offline por padrão: o modelo já está no cache; nada sai da máquina. Para baixar um modelo novo,
# rode uma vez com HF_HUB_OFFLINE=0.
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")

DEFAULT_MODEL = "facebook/wav2vec2-lv-60-espeak-cv-ft"
SR = 16000

# --------------------------------------------------------------------------------------------
# Inventário de fones (tokens do vocabulário espeak dos modelos wav2vec2-*-espeak-cv-ft)
# --------------------------------------------------------------------------------------------
EN_CONS = "p b t d k ɡ f v θ ð s z ʃ ʒ h tʃ dʒ m n ŋ l ɹ w j ɾ".split()
EN_VOW = "iː ɪ eɪ ɛ æ ɑː ɔː oʊ ʊ uː ʌ ə ɚ ɜː aɪ aʊ ɔɪ".split()
# Fones típicos de quem tem PT-BR como L1 (hipóteses de erro extras).
PT_EXTRA = "i u e o a ɔ ɐ x χ ʁ r ɨ".split()
ERROR_CANDIDATES = EN_CONS + EN_VOW + PT_EXTRA
EPENTHETIC = "i ɪ ə ɨ iː ᵻ".split()
PROTHETIC = "i ɪ e ɛ ə".split()  # "estudent", "eschool"

VOWEL_TOKENS = set(EN_VOW + "i u e o a ɔ ɐ ɨ ᵻ ɑ ɒ ɜ iə ɪɹ ɛɹ ʊɹ ɑːɹ ɔːɹ oːɹ aɪɚ aɪə ɚ oː eː əl".split())
STOPS = set("p b t d k ɡ".split())

# Classes de equivalência: realizações que NÃO contam como erro para um alvo en-US.
# SIMÉTRICAS: todos os membros valem uns pelos outros.
_SYM_GROUPS = [
    ["iː", "i"],
    ["ɑː", "ɑ", "ɔ", "ɔː"],  # fusão cot/caught, padrão em boa parte dos EUA
    ["oʊ", "o", "oː", "əʊ"],
    ["eɪ", "e", "eː", "ɛɪ"],
    ["uː", "u", "ʉ"],
    ["ɛ", "e", "ɛː"],
    ["æ", "æː"],
    ["ɹ", "ɻ"],
    ["l", "ɫ", "l̩"],
    ["n", "n̩"],
    ["k", "kʰ"],
    ["p", "pʰ"],
    ["tʃ", "tʃʰ"],
    ["ɚ", "ɜː", "ɜ"],
]
# DIRECIONAIS: o alvo (chave) aceita as realizações listadas, mas não o contrário
# (ex.: alvo /t/ aceita flap [ɾ]; alvo /d/ não aceita [t]).
_DIRECTED = {
    "ɪ": ["ᵻ"],
    "ə": ["ɐ", "ᵻ", "ʌ", "ɪ"],  # átona: ɪ também é comum no inglês americano ("students")
    "ʌ": ["ɐ", "ə"],
    "ʊ": ["ə", "ɐ"],  # redução de 'good' etc.; o erro PT-BR típico (ʊ -> u) continua marcado
    "ɾ": ["t", "d"],
    "t": ["ɾ", "ʔ", "tʰ"],  # flap e oclusiva glotal: alofones americanos
    "d": ["ɾ"],
}
EQUIV: dict[str, set[str]] = {}
for g in _SYM_GROUPS:
    for tok in g:
        EQUIV.setdefault(tok, {tok}).update(g)
for tok, alts in _DIRECTED.items():
    EQUIV.setdefault(tok, {tok}).update(alts)

# Fones compostos do espeak: variantes multi-token aceitáveis e erros específicos.
# Omissão do r em coda NÃO é marcada na E0: os dois modelos testados omitem o r final em fala
# americana correta (ex.: "here" -> h iː), então marcar isso daria falso alarme sistemático.
# O erro PT-BR de trocar o r de coda por [h]/[x] ("cah") continua coberto.
COMPOUND_OK = {
    "ɑːɹ": [["ɑː", "ɹ"], ["ɑ", "ɹ"], ["ɔːɹ"], ["ɑː"]],
    "ɔːɹ": [["ɔː", "ɹ"], ["oːɹ"], ["oʊ", "ɹ"], ["o", "ɹ"], ["ɔ", "ɹ"], ["ɔː"], ["oː"]],
    "oːɹ": [["ɔːɹ"], ["oʊ", "ɹ"], ["o", "ɹ"], ["ɔː", "ɹ"], ["oː"], ["ɔː"]],
    "ɪɹ": [["ɪ", "ɹ"], ["iː", "ɹ"], ["i", "ɹ"], ["ɪ", "ɚ"], ["i", "ɚ"], ["iː"], ["ɪ"], ["ɪə"], ["iə"]],
    "ɛɹ": [["ɛ", "ɹ"], ["e", "ɹ"], ["eɪ", "ɹ"], ["ɛ", "ɚ"], ["ɛə"], ["ɛ"]],
    "ʊɹ": [["ʊ", "ɹ"], ["uː", "ɹ"], ["ʊ", "ɚ"], ["ɔːɹ"], ["ʊə"]],
    "aɪɚ": [["aɪ", "ɚ"], ["aɪ", "ɹ"], ["aɪ", "ə", "ɹ"], ["aɪə"]],
    "aɪə": [["aɪ", "ə"], ["aɪ", "ɚ"]],
    "iə": [["iː", "ə"], ["i", "ə"], ["iː", "ɐ"], ["iː"], ["i"]],
    "əl": [["ə", "l"], ["l̩"], ["l"], ["ɫ"], ["ʊ", "l"]],  # l silábico (table)
    "ɜː": [["ɚ"], ["ɜː", "ɹ"], ["ɚ", "ɹ"], ["ɜ"]],
    "ɚ": [["ɜː"], ["ə", "ɹ"], ["ɚ", "ɹ"], ["ɐ", "ɹ"]],
}
COMPOUND_ERR = {  # rótulo = o que foi "ouvido": r de coda à moda PT-BR ([h]/[x])
    "ɑːɹ": [["ɑː", "h"], ["ɑː", "x"]],
    "ɔːɹ": [["ɔː", "h"], ["ɔː", "x"]],
    "oːɹ": [["oː", "h"], ["oː", "x"]],
    "ɪɹ": [["iː", "h"], ["iː", "x"]],
    "ɛɹ": [["ɛ", "h"], ["ɛ", "x"]],
    "ʊɹ": [["ʊ", "h"], ["uː", "x"]],
}

# Variantes americanas do CMUdict (pronúncias alternativas por palavra) são aceitas fone a fone.
# Extras manuais mínimos, com fonte: 'want' /wʌnt/ (Merriam-Webster lista \ˈwənt\).
EXTRA_VARIANTS = {"want": [["w", "ʌ", "n", "t"]]}
_ARPA = {
    "AA": "ɑː", "AE": "æ", "AH0": "ə", "AH": "ʌ", "AO": "ɔː", "AW": "aʊ", "AY": "aɪ", "EH": "ɛ",
    "ER0": "ɚ", "ER": "ɜː", "EY": "eɪ", "IH": "ɪ", "IY": "iː", "OW": "oʊ", "OY": "ɔɪ", "UH": "ʊ",
    "UW": "uː", "B": "b", "CH": "tʃ", "D": "d", "DH": "ð", "F": "f", "G": "ɡ", "HH": "h", "JH": "dʒ",
    "K": "k", "L": "l", "M": "m", "N": "n", "NG": "ŋ", "P": "p", "R": "ɹ", "S": "s", "SH": "ʃ",
    "T": "t", "TH": "θ", "V": "v", "W": "w", "Y": "j", "Z": "z", "ZH": "ʒ",
}
_CMU = None


def cmu_variants(word: str) -> list[list[str]]:
    global _CMU
    if _CMU is None:
        try:
            import cmudict

            _CMU = cmudict.dict()
        except Exception:  # noqa: BLE001 - CMUdict é opcional
            _CMU = {}
    out = []
    for pron in _CMU.get(word.lower(), []):
        ipa = []
        for ph in pron:
            base = ph.rstrip("012")
            ipa.append(_ARPA.get(ph) or _ARPA.get(base, base.lower()))
        out.append(ipa)
    return out + EXTRA_VARIANTS.get(word.lower(), [])


FUNCTION_WORDS = {
    "the", "a", "an", "to", "of", "and", "for", "at", "are", "you", "your", "can", "was", "her",
    "him", "his", "them", "than", "that", "as", "or", "but", "from", "some", "be", "been", "do",
    "does", "has", "have", "had", "is", "it", "in", "on", "with", "we", "he", "she", "me", "my",
}
FUNCTION_VOWELS = {"ə", "ɐ", "ɪ", "i", "iː", "ʌ", "ᵻ", "u", "uː", "ʊ", "æ", "ɛ", "eɪ", "ɚ", "ɑː", "ɔ"}

# Categorias para o "erro mais impactante" (peso) e dica em PT-BR.
CATEGORIES = {
    "th": (1.0, "TH: ponha a ponta da língua entre os dentes e sopre (θ em 'think') ou vibre (ð em 'this'). Não troque por s/t/f/d."),
    "vowel_length": (1.0, "Vogal curta x longa: 'ship' /ɪ/ é curta e relaxada; 'sheep' /iː/ é longa e tensa. Mudam o sentido."),
    "epenthesis": (0.9, "Vogal extra: não acrescente 'i' no fim (big, não 'bigui'), nem antes de s+consoante ('school', não 'eschool')."),
    "final_consonant": (0.9, "Consoante final omitida: feche a palavra com a consoante (walked = walk-t, world = wor-l-d)."),
    "h_r": (1.0, "H x R: o R inicial do inglês (red, rice) é retroflexo, sem o 'rr' aspirado do português; o H (house) é só um sopro."),
    "r_coda": (0.6, "R final americano: mantenha o R retroflexo em car/here/her (não o deixe sumir)."),
    "palatalization": (0.8, "T/D antes de 'i': em inglês 'tea' é t-i, não 'tchi' (não palatalize como no português)."),
    "vowel": (0.7, "Qualidade da vogal diferente da esperada."),
    "consonant": (0.7, "Consoante diferente da esperada."),
}


def same(a: str, b: str) -> bool:
    return a == b or b in EQUIV.get(a, {a})


def categorize(kind: str, exp: str | None, heard: str | None, word_final: bool) -> str:
    if kind == "insertion":
        return "epenthesis"
    if exp in ("θ", "ð") or heard in ("θ", "ð"):
        return "th"
    if {exp, heard} & {"h", "x", "χ", "ʁ"} and {exp, heard} & {"ɹ", "r", "ɾ", "h", "x", "χ", "ʁ"}:
        return "h_r"
    if kind == "deletion" and exp == "h":
        return "h_r"
    if exp in ("ɪ", "iː", "i") and heard in ("ɪ", "iː", "i", "ᵻ"):
        return "vowel_length"
    if exp in COMPOUND_ERR and kind == "substitution" and heard and "ɹ" not in heard:
        return "r_coda"
    if exp in ("t", "d") and heard in ("tʃ", "dʒ", "ʃ"):
        return "palatalization"
    if kind == "deletion" and exp not in VOWEL_TOKENS and word_final:
        return "final_consonant"
    if exp in VOWEL_TOKENS:
        return "vowel"
    return "consonant"


# --------------------------------------------------------------------------------------------
# G2P (espeak-ng en-us, embutido na wheel espeakng-loader)
# --------------------------------------------------------------------------------------------
_BACKEND = None


def _backend():
    global _BACKEND
    if _BACKEND is None:
        import espeakng_loader
        from phonemizer.backend.espeak.wrapper import EspeakWrapper

        EspeakWrapper.set_library(espeakng_loader.get_library_path())
        EspeakWrapper.set_data_path(espeakng_loader.get_data_path())
        from phonemizer.backend import EspeakBackend

        _BACKEND = EspeakBackend("en-us", preserve_punctuation=False, with_stress=False)
    return _BACKEND


WORD_RE = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?")


def g2p(text: str) -> list[tuple[str, list[str]]]:
    """Lista de (palavra, fones). Frase inteira (mantém flap/ligações); se o espeak fundir palavras
    ("I am" -> uma palavra), cai para fonemização palavra por palavra."""
    from phonemizer.separator import Separator

    words = WORD_RE.findall(text)
    if not words:
        raise ValueError("texto sem palavras")
    sep = Separator(phone=" ", word="|")
    b = _backend()
    out = b.phonemize([text], separator=sep, strip=True)[0]
    chunks = [c.split() for c in out.split("|") if c.strip()]
    if len(chunks) != len(words):
        outs = b.phonemize(words, separator=sep, strip=True)
        chunks = [[p for p in o.replace("|", " ").split()] for o in outs]
    return list(zip(words, chunks))


# --------------------------------------------------------------------------------------------
# Modelo
# --------------------------------------------------------------------------------------------
def load_audio(path: str | Path):
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly

    a, sr = sf.read(str(path), dtype="float32", always_2d=True)
    a = a.mean(axis=1)
    if sr != SR:
        g = math.gcd(sr, SR)
        a = resample_poly(a, SR // g, sr // g).astype("float32")
    peak = float(np.abs(a).max()) if a.size else 0.0
    if peak > 0:
        a = a / peak * 0.9
    return a


@dataclass
class Model:
    model_id: str
    model: object
    fe: object
    vocab: dict[str, int]
    inv: dict[int, str]
    blank: int
    load_s: float


def load_model(model_id: str = DEFAULT_MODEL, threads: int | None = None, int8: bool = False) -> Model:
    import json

    import torch
    from transformers import Wav2Vec2FeatureExtractor, Wav2Vec2ForCTC
    from transformers.utils import logging as hf_logging

    hf_logging.set_verbosity_error()
    hf_logging.disable_progress_bar()
    if threads:
        torch.set_num_threads(threads)
    t0 = time.perf_counter()
    offline = os.environ.get("HF_HUB_OFFLINE") == "1"
    m = Wav2Vec2ForCTC.from_pretrained(model_id, local_files_only=offline)
    fe = Wav2Vec2FeatureExtractor.from_pretrained(model_id, local_files_only=offline)
    m.eval()
    if int8:  # experimental: quantização dinâmica int8 das camadas lineares (CPU)
        import gc

        m = torch.ao.quantization.quantize_dynamic(m, {torch.nn.Linear}, dtype=torch.qint8)
        gc.collect()
    from huggingface_hub import hf_hub_download

    vpath = hf_hub_download(model_id, "vocab.json", local_files_only=offline)
    vocab = json.loads(Path(vpath).read_text(encoding="utf-8"))
    if isinstance(next(iter(vocab.values())), dict):
        vocab = next(iter(vocab.values()))
    inv = {v: k for k, v in vocab.items()}
    return Model(model_id, m, fe, vocab, inv, int(m.config.pad_token_id), time.perf_counter() - t0)


def emissions(mdl: Model, audio):
    import torch

    x = mdl.fe(audio, sampling_rate=SR, return_tensors="pt").input_values
    with torch.inference_mode():
        logits = mdl.model(x).logits[0]
    return torch.log_softmax(logits.float(), dim=-1)


def greedy(mdl: Model, logp) -> list[str]:
    ids = logp.argmax(-1).tolist()
    out, prev = [], None
    for i in ids:
        if i != prev and i != mdl.blank:
            tok = mdl.inv.get(i, "")
            if tok and not tok.startswith("<"):
                out.append(tok)
        prev = i
    return out


# --------------------------------------------------------------------------------------------
# GOP por teste de hipóteses CTC
# --------------------------------------------------------------------------------------------
@dataclass
class Hyp:
    seq: tuple[str, ...]
    slot: tuple  # ("pos", i) | ("ins", after_i)
    ok: bool
    kind: str  # canonical | variant | substitution | deletion | insertion
    heard: str


def _ctc_ll(mdl: Model, logp, seqs: list[tuple[str, ...]], chunk: int = 256) -> list[float]:
    import torch
    import torch.nn.functional as F

    used = sorted({mdl.vocab[t] for s in seqs for t in s} | {mdl.blank})
    remap = {c: i for i, c in enumerate(used)}
    sub = logp[:, used]  # [T, C']
    T = sub.shape[0]
    blank = remap[mdl.blank]
    res: list[float] = []
    for k in range(0, len(seqs), chunk):
        part = seqs[k:k + chunk]
        B = len(part)
        lp = sub.unsqueeze(1).expand(T, B, sub.shape[1]).contiguous()
        tg = torch.tensor([remap[mdl.vocab[t]] for s in part for t in s], dtype=torch.long)
        tl = torch.tensor([len(s) for s in part], dtype=torch.long)
        il = torch.full((B,), T, dtype=torch.long)
        loss = F.ctc_loss(lp, tg, il, tl, blank=blank, reduction="none", zero_infinity=False)
        res.extend((-loss).tolist())
    return [(-1e9 if (math.isinf(v) or math.isnan(v)) else v) for v in res]


def lexical_oks(flat: list[str], widx: list[int], words: list[str]) -> tuple[dict[int, set[str]], set[int]]:
    """Fones aceitáveis vindos das variantes do dicionário (CMUdict + extras), alinhadas à referência
    espeak da palavra. Devolve ({posição: fones aceitos}, {posições cuja omissão é aceita})."""
    extra: dict[int, set[str]] = {}
    dels: set[int] = set()
    for k, w in enumerate(words):
        idxs = [i for i in range(len(flat)) if widx[i] == k]
        ref = [flat[i] for i in idxs]
        for var in cmu_variants(w):
            for ri, hp in _align_free(ref, var):
                if ri is None:
                    continue
                gi = idxs[ri]
                if hp is None:
                    dels.add(gi)
                elif not same(ref[ri], hp) and (ref[ri] in VOWEL_TOKENS) == (hp in VOWEL_TOKENS):
                    extra.setdefault(gi, set()).add(hp)
    return extra, dels


def _build_hyps(flat: list[str], widx: list[int], words: list[str], vocab: dict[str, int],
                lex_ok: dict[int, set[str]], lex_del: set[int]) -> list[Hyp]:
    n = len(flat)
    hyps: list[Hyp] = [Hyp(tuple(flat), ("canon",), True, "canonical", "")]
    in_voc = lambda t: t in vocab  # noqa: E731
    cands = [c for c in ERROR_CANDIDATES if in_voc(c)]

    def put(i: int, repl: list[str], ok: bool, kind: str, heard: str):
        if all(in_voc(t) for t in repl):
            hyps.append(Hyp(tuple(flat[:i] + repl + flat[i + 1:]), ("pos", i), ok, kind, heard))

    for i, tok in enumerate(flat):
        w = words[widx[i]].lower()
        nxt = flat[i + 1] if i + 1 < n else None
        prv = flat[i - 1] if i > 0 else None
        ok_single = set(EQUIV.get(tok, {tok}))
        if w in FUNCTION_WORDS and tok in VOWEL_TOKENS:
            ok_single |= FUNCTION_VOWELS
        ok_single |= lex_ok.get(i, set())
        if tok == "æ" and nxt in ("n", "m", "ŋ"):  # æ elevado antes de nasal (thank, man): padrão EUA
            ok_single |= {"ɛ", "e", "eɪ"}
        for v in ok_single - {tok}:
            put(i, [v], True, "variant", v)
        for seq in COMPOUND_OK.get(tok, []):
            put(i, seq, True, "variant", " ".join(seq))
        # omissão: aceitável em alguns contextos (r de ligação, geminada, função)
        del_ok = (
            i in lex_del
            or (tok == "ɹ" and prv in VOWEL_TOKENS and (nxt is None or nxt not in VOWEL_TOKENS))  # r de coda
            or (tok == "ɹ" and prv in ("ɚ", "ɜː"))  # r de ligação
            or (tok == "ɚ" and nxt == "ɹ")  # ɚ+ɹ duplicado pelo espeak
            or (tok == "t" and prv == "n" and (nxt is None or nxt in VOWEL_TOKENS))  # want it -> wan(n)it
            or (nxt is not None and same(tok, nxt))  # geminada entre palavras (want tea)
            or (w in FUNCTION_WORDS and (tok in ("h", "d") or tok in VOWEL_TOKENS))
        )
        put(i, [], del_ok, "variant" if del_ok else "deletion", "∅")
        for c in cands:
            if c in ok_single or c == tok:
                continue
            put(i, [c], False, "substitution", c)
        for seq in COMPOUND_ERR.get(tok, []):
            put(i, seq, False, "substitution", " ".join(seq))
    # inserções: vogal epentética após consoante final de palavra / entre oclusiva e consoante;
    # vogal protética antes de s+consoante inicial.
    for i, tok in enumerate(flat):
        last_of_word = i + 1 == n or widx[i + 1] != widx[i]
        nxt = flat[i + 1] if i + 1 < n else None
        if tok in VOWEL_TOKENS:
            continue
        medial_cluster = (not last_of_word) and tok in STOPS and nxt is not None and nxt not in VOWEL_TOKENS
        if last_of_word or medial_cluster:
            for v in EPENTHETIC:
                if in_voc(v):
                    hyps.append(Hyp(tuple(flat[:i + 1] + [v] + flat[i + 1:]), ("ins", i), False, "insertion", v))
    for i, tok in enumerate(flat):
        first_of_word = i == 0 or widx[i - 1] != widx[i]
        if first_of_word and tok == "s" and i + 1 < n and widx[i + 1] == widx[i] and flat[i + 1] not in VOWEL_TOKENS:
            for v in PROTHETIC:
                if in_voc(v):
                    hyps.append(Hyp(tuple(flat[:i] + [v] + flat[i:]), ("ins", i - 0.5), False, "insertion", v))
    return hyps


def _sigmoid(x: float) -> float:
    return 1.0 / (1.0 + math.exp(-max(-50.0, min(50.0, x))))


def _align_free(ref: list[str], hyp: list[str]) -> list[tuple[int | None, str | None]]:
    """Levenshtein com custo fonético simples; devolve pares (índice_ref|None, fone_ouvido|None)."""
    def sub_cost(a, b):
        if same(a, b) or same(b, a):
            return 0.0
        if (a in VOWEL_TOKENS) == (b in VOWEL_TOKENS):
            return 0.7
        return 1.2

    n, m = len(ref), len(hyp)
    D = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        D[i][0] = i
    for j in range(1, m + 1):
        D[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            D[i][j] = min(D[i - 1][j] + 1, D[i][j - 1] + 1, D[i - 1][j - 1] + sub_cost(ref[i - 1], hyp[j - 1]))
    i, j, path = n, m, []
    while i > 0 or j > 0:
        if i > 0 and j > 0 and abs(D[i][j] - (D[i - 1][j - 1] + sub_cost(ref[i - 1], hyp[j - 1]))) < 1e-9:
            path.append((i - 1, hyp[j - 1]))
            i -= 1
            j -= 1
        elif i > 0 and abs(D[i][j] - (D[i - 1][j] + 1)) < 1e-9:
            path.append((i - 1, None))
            i -= 1
        else:
            path.append((None, hyp[j - 1]))
            j -= 1
    return path[::-1]


def _expand(tokens: list[str]) -> list[str]:
    """Normaliza compostos para o alinhamento livre (ɑːɹ -> ɑː ɹ etc.)."""
    out = []
    for t in tokens:
        if t in COMPOUND_OK and t not in ("ɜː", "ɚ"):
            out.extend(COMPOUND_OK[t][0])
        else:
            out.append(t)
    return out


def _free_ok(tok: str, heard: list[str], word: str, extra: set[str] | None = None) -> bool:
    """Veredito do método de decodificação livre para um fone da referência."""
    if not heard:
        return False
    singles = set(EQUIV.get(tok, {tok})) | (extra or set())
    if word.lower() in FUNCTION_WORDS and tok in VOWEL_TOKENS:
        singles |= FUNCTION_VOWELS
    if len(heard) == 1 and heard[0] in singles:
        return True
    seqs = [tuple(_expand([tok]))] + [tuple(v) for v in COMPOUND_OK.get(tok, [])]
    return tuple(heard) in seqs or all(same(tok, h) or h in singles for h in heard)


def assess(mdl: Model, text: str, audio, threshold: float = 1.5, debug: bool = False) -> dict:
    """threshold: margem (nats) que a melhor hipótese de ERRO precisa ter sobre a melhor
    ACEITÁVEL para marcar o fone como errado. 0 = basta ser mais provável."""
    t0 = time.perf_counter()
    ref = g2p(text)
    words = [w for w, _ in ref]
    flat: list[str] = []
    widx: list[int] = []
    for k, (_, ph) in enumerate(ref):
        for p in ph:
            if p not in mdl.vocab:  # fallback: quebra em caracteres conhecidos
                for ch in p:
                    if ch in mdl.vocab:
                        flat.append(ch)
                        widx.append(k)
                continue
            flat.append(p)
            widx.append(k)
    t1 = time.perf_counter()
    logp = emissions(mdl, audio)
    t2 = time.perf_counter()
    free = greedy(mdl, logp)

    lex_ok, lex_del = lexical_oks(flat, widx, words)
    hyps = _build_hyps(flat, widx, words, mdl.vocab, lex_ok, lex_del)
    uniq = list(dict.fromkeys(h.seq for h in hyps))
    lls = dict(zip(uniq, _ctc_ll(mdl, logp, uniq)))
    ll0 = lls[tuple(flat)]
    t3 = time.perf_counter()

    # por fone: melhor aceitável x melhor erro
    best_ok = {i: (ll0, flat[i]) for i in range(len(flat))}
    best_err: dict = {}
    ins_err: dict = {}
    for h in hyps:
        ll = lls[h.seq]
        if h.slot[0] == "pos":
            i = h.slot[1]
            if h.ok:
                if ll > best_ok[i][0]:
                    best_ok[i] = (ll, h.heard)
            elif i not in best_err or ll > best_err[i][0]:
                best_err[i] = (ll, h.heard, h.kind)
        elif h.slot[0] == "ins":
            i = h.slot[1]
            if i not in ins_err or ll > ins_err[i][0]:
                ins_err[i] = (ll, h.heard)

    # alinhamento livre (diagnóstico)
    flat_x, map_x = [], []
    for i, t in enumerate(flat):
        for p in _expand([t]):
            flat_x.append(p)
            map_x.append(i)
    path = _align_free(flat_x, _expand(free))
    free_by_phone: dict[int, list[str]] = {i: [] for i in range(len(flat))}
    free_ins: dict[int, list[str]] = {}
    last_i = -1
    for ri, hp in path:
        if ri is not None:
            i = map_x[ri]
            last_i = i
            if hp is not None:
                free_by_phone[i].append(hp)
        elif hp is not None:
            free_ins.setdefault(last_i, []).append(hp)

    out_words = []
    errors = []
    dbg_ins: list[dict] = []
    for k, w in enumerate(words):
        idxs = [i for i in range(len(flat)) if widx[i] == k]
        phones = []
        for i in idxs:
            ok_ll, ok_lab = best_ok[i]
            err = best_err.get(i)
            llr = ok_ll - (err[0] if err else -1e9)
            score = round(100 * _sigmoid(llr), 1)
            is_err = err is not None and llr < -threshold
            word_final = i == idxs[-1] or all(flat[j] in VOWEL_TOKENS for j in idxs[idxs.index(i) + 1:])
            ph = {
                "expected": flat[i],
                "heard": err[1] if is_err else flat[i],
                "score": score,
                "error": err[2] if is_err else None,
                "llr": round(llr, 2),
                "free_decode": " ".join(free_by_phone[i]) or "∅",
            }
            if debug:
                ph["alt"] = err[1] if err else None
                ph["alt_kind"] = err[2] if err else None
                ph["free_ok"] = _free_ok(flat[i], free_by_phone[i], w, lex_ok.get(i)) or (
                    # omissão aceitável (r de ligação, geminada) também vale no método livre
                    not free_by_phone[i] and best_ok[i][1] == "∅")
            if is_err:
                kind = err[2]
                cat = categorize(kind, flat[i], err[1], word_final)
                ph["category"] = cat
                errors.append({"word": w, "word_index": k, "type": kind, "expected": flat[i],
                               "heard": err[1], "llr": llr, "category": cat})
            phones.append(ph)
        insertions = []
        slots = [s for s in ins_err if (isinstance(s, int) and s in idxs) or
                 (not isinstance(s, int) and math.ceil(s) in idxs and math.ceil(s) == idxs[0])]
        for s in sorted(slots):
            ll, heard = ins_err[s]
            llr = ll0 - ll
            pos = "antes" if not isinstance(s, int) else f"depois de {flat[s]}"
            if debug:
                dbg_ins.append({"word_index": k, "heard": heard, "position": pos, "llr": round(llr, 2)})
            if llr < -threshold:
                insertions.append({"heard": heard, "position": pos, "score": round(100 * _sigmoid(llr), 1),
                                   "llr": round(llr, 2)})
                errors.append({"word": w, "word_index": k, "type": "insertion", "expected": None,
                               "heard": heard, "llr": llr, "category": "epenthesis"})
        scores = [p["score"] for p in phones] + [i["score"] for i in insertions]
        wscore = round(min(scores), 1) if scores else 0.0
        out_words.append({
            "word": w,
            "expected": " ".join(flat[i] for i in idxs),
            "heard": " ".join(
                (p["heard"] if p["heard"] != "∅" else "") for p in phones
            ).strip() + ("".join(" +" + x["heard"] for x in insertions)),
            "free_decode": " ".join(" ".join(free_by_phone[i]) for i in idxs).strip()
            + "".join(" +" + " ".join(free_ins.get(i, [])) for i in idxs if free_ins.get(i)),
            "score": wscore,
            "ok": not any(p["error"] for p in phones) and not insertions,
            "phones": phones,
            "insertions": insertions,
        })

    top = None
    if errors:
        def impact(e):
            return min(10.0, -e["llr"]) * CATEGORIES[e["category"]][0]
        e = max(errors, key=impact)
        top = {k: e[k] for k in ("word", "word_index", "type", "expected", "heard", "category")}
        top["hint_pt"] = CATEGORIES[e["category"]][1]
    t4 = time.perf_counter()
    extra = {}
    if debug:
        free_ins_dbg = []
        for i, hs in free_ins.items():
            k = widx[i] if i >= 0 else 0
            free_ins_dbg.append({"word_index": k, "heard": hs,
                                 "vowel": any(h in VOWEL_TOKENS for h in hs)})
        extra = {"debug": {"insertion_slots": dbg_ins, "free_insertions": free_ins_dbg}}
    return {
        "text": text,
        "model": mdl.model_id,
        "threshold": threshold,
        "duration_s": round(len(audio) / SR, 2),
        "sentence_score": round(sum(w["score"] for w in out_words) / len(out_words), 1),
        "words": out_words,
        "free_decode": " ".join(free),
        "top_error": top,
        "n_errors": len(errors),
        "timing_s": {"g2p": round(t1 - t0, 3), "acoustic": round(t2 - t1, 3),
                     "gop": round(t3 - t2, 3), "total": round(t4 - t0, 3), "n_hypotheses": len(uniq)},
        **extra,
    }
