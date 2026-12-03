"""Sonda da fase E0 do avaliador local de pronúncia (inglês americano).

Rodar SEMPRE no venv isolado (nunca no Python do sistema, que serve a voz ao vivo):
  PY=C:/Users/Jonathan/.jarvis/venvs/pron/Scripts/python.exe

  $PY -X utf8 pron_probe.py --text "I think so." --wav clip.wav          # JSON do resultado
  $PY -X utf8 pron_probe.py --text "I think so." --record 4             # grava 4 s do mic padrão
  $PY -X utf8 pron_probe.py --bench                                      # banco sintético
  $PY -X utf8 pron_probe.py --bench --model facebook/wav2vec2-xlsr-53-espeak-cv-ft
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import assessor as A  # noqa: E402

BENCH_DIR = A.JARVIS_HOME / "pron-bench"
REC_DIR = BENCH_DIR / "recordings"
# Fixado em 1.5 ANTES de rodar o conjunto held-out (meio do intervalo 1–2 visto no dev).
DEFAULT_THRESHOLD = 1.5


def _rss_mb() -> float | None:
    try:
        import psutil

        return round(psutil.Process().memory_info().rss / 2**20, 1)
    except Exception:  # noqa: BLE001 - psutil é opcional
        return None


def _peak_mb() -> float | None:
    try:
        import psutil

        mi = psutil.Process().memory_info()
        return round(getattr(mi, "peak_wset", mi.rss) / 2**20, 1)
    except Exception:  # noqa: BLE001
        return None


def _mem() -> dict | None:
    """RSS, memória comprometida (private) e pico do working set, em MB."""
    try:
        import psutil

        mi = psutil.Process().memory_info()
        f = lambda v: round(v / 2**20, 1)  # noqa: E731
        return {"rss_mb": f(mi.rss), "private_mb": f(getattr(mi, "private", 0)),
                "peak_wset_mb": f(getattr(mi, "peak_wset", 0)), "peak_pagefile_mb": f(getattr(mi, "peak_pagefile", 0))}
    except Exception:  # noqa: BLE001
        return None


def record(seconds: float, out: Path, device: str | None = None) -> Path:
    import numpy as np
    import sounddevice as sd
    import soundfile as sf

    out.parent.mkdir(parents=True, exist_ok=True)
    print(f"Gravando {seconds:.0f} s do microfone padrão em 1 s...", file=sys.stderr)
    time.sleep(1.0)
    print(">>> FALE AGORA", file=sys.stderr)
    dev = int(device) if device and device.isdigit() else device
    audio = sd.rec(int(seconds * A.SR), samplerate=A.SR, channels=1, dtype="float32", device=dev)
    sd.wait()
    print("<<< fim da gravação", file=sys.stderr)
    a = audio[:, 0]
    if float(np.abs(a).max()) < 1e-3:
        print("AVISO: áudio praticamente mudo (microfone certo?)", file=sys.stderr)
    sf.write(str(out), a, A.SR)
    return out


# ------------------------------------------------------------------------------------------
# Banco sintético
# ------------------------------------------------------------------------------------------
def _norm_heard(h: str) -> set[str]:
    return set(A.EQUIV.get(h, {h})) | {h}


def _eval_gop(res: dict, pair: dict, tau: float, variant: str) -> dict:
    """Recalcula marcações para o limiar tau a partir do debug (llr de cada hipótese)."""
    words = res["words"]
    ins = res["debug"]["insertion_slots"]
    flagged_words = set()
    hit_phone = False
    for k, w in enumerate(words):
        for p in w["phones"]:
            if p["alt"] is not None and p["llr"] < -tau:
                flagged_words.add(k)
                if variant == "err" and k == pair["word"] and pair["kind"] in ("sub", "del"):
                    if p["expected"] == pair["exp"] or A.same(pair["exp"], p["expected"]):
                        if pair["kind"] == "del" and p["alt_kind"] == "deletion":
                            hit_phone = True
                        if pair["kind"] == "sub" and p["alt_kind"] == "substitution" and (
                                _norm_heard(p["alt"]) & set(pair["heard"])):
                            hit_phone = True
    for s in ins:
        if s["llr"] < -tau:
            flagged_words.add(s["word_index"])
            if variant == "err" and pair["kind"] == "ins" and s["word_index"] == pair["word"] and (
                    _norm_heard(s["heard"]) & set(pair["heard"])):
                hit_phone = True
    return {"flagged": sorted(flagged_words), "hit_phone": hit_phone}


def _eval_free(res: dict, pair: dict, variant: str) -> dict:
    words = res["words"]
    flagged = set()
    hit_phone = False
    for k, w in enumerate(words):
        for p in w["phones"]:
            if not p["free_ok"]:
                flagged.add(k)
                if variant == "err" and k == pair["word"] and pair["kind"] in ("sub", "del") and (
                        p["expected"] == pair["exp"]):
                    heard = p["free_decode"].split()
                    if pair["kind"] == "del" and p["free_decode"] == "∅":
                        hit_phone = True
                    if pair["kind"] == "sub" and any(_norm_heard(h) & set(pair["heard"]) for h in heard):
                        hit_phone = True
    for fi in res["debug"]["free_insertions"]:
        if fi["vowel"]:
            flagged.add(fi["word_index"])
            if variant == "err" and pair["kind"] == "ins" and fi["word_index"] == pair["word"] and any(
                    _norm_heard(h) & set(pair["heard"]) for h in fi["heard"]):
                hit_phone = True
    return {"flagged": sorted(flagged), "hit_phone": hit_phone}


BENCH_SETS = {  # nome -> (arquivo de pares, manifesto em pron-bench/, vozes en-US)
    "dev": ("bench_pairs.json", "manifest.json", {"openai-coral", "openai-onyx"}),
    "heldout": ("bench_pairs_heldout.json", "manifest_heldout.json", {"openai-ash", "openai-sage"}),
}


def bench(model_id: str, threads: int, taus: list[float], out_json: Path | None, bench_set: str = "dev",
          int8: bool = False) -> dict:
    t_start = time.perf_counter()
    pairs_file, manifest_file, us = BENCH_SETS[bench_set]
    pairs = {p["id"]: p for p in json.loads((HERE / pairs_file).read_text(encoding="utf-8"))["pairs"]}
    manifest = json.loads((BENCH_DIR / manifest_file).read_text(encoding="utf-8"))
    rss0 = _rss_mb()
    mdl = A.load_model(model_id, threads, int8=int8)
    rss_loaded = _rss_mb()
    rows = []
    lat = []
    first = None
    for item in manifest:
        pair = pairs[item["id"]]
        audio = A.load_audio(BENCH_DIR / item["wav"])
        t0 = time.perf_counter()
        res = A.assess(mdl, pair["target"], audio, threshold=0.0, debug=True)
        dt = time.perf_counter() - t0
        if first is None:
            first = dt
        else:
            lat.append((dt, res["duration_s"], res["timing_s"]))
        rows.append({"item": item, "res": res})

    def metrics(method: str, tau: float | None, voices: set[str]):
        det_w = det_p = n_err = 0
        fa_sent = n_ok = 0
        fa_words = n_ok_words = 0
        other_fa = other_n = 0
        misses = []
        fas = []
        for r in rows:
            it, res = r["item"], r["res"]
            if it["voice"] not in voices:
                continue
            pair = pairs[it["id"]]
            ev = _eval_gop(res, pair, tau, it["variant"]) if method == "gop" else _eval_free(res, pair, it["variant"])
            nw = len(res["words"])
            if it["variant"] == "err" and pair.get("valid", True) is False:
                continue
            if it["variant"] == "err":
                n_err += 1
                if pair["word"] in ev["flagged"]:
                    det_w += 1
                else:
                    misses.append(f"{it['id']}/{it['voice']}")
                det_p += ev["hit_phone"]
                other_n += nw - 1
                other_fa += len([k for k in ev["flagged"] if k != pair["word"]])
            else:
                n_ok += 1
                n_ok_words += nw
                fa_words += len(ev["flagged"])
                if ev["flagged"]:
                    fa_sent += 1
                    fas.append(f"{it['id']}/{it['voice']}:" + ",".join(res["words"][k]["word"] for k in ev["flagged"]))
        pct = lambda a, b: round(100 * a / b, 1) if b else None  # noqa: E731
        return {
            "n_err_clips": n_err, "word_detect_pct": pct(det_w, n_err), "phone_detect_pct": pct(det_p, n_err),
            "n_ok_clips": n_ok, "fa_sentence_pct": pct(fa_sent, n_ok), "fa_word_pct": pct(fa_words, n_ok_words),
            "fa_other_words_in_err_clips_pct": pct(other_fa, other_n),
            "misses": misses, "false_alarms": fas,
        }

    gb = {"piper-en_GB"}
    summary = {"model": model_id, "set": bench_set, "threads": threads, "int8": int8, "load_s": round(mdl.load_s, 2),
               "rss_mb_before_load": rss0, "rss_mb_after_load": rss_loaded, "peak_mb": _peak_mb(),
               "first_clip_s": round(first, 3) if first else None}
    if lat:
        tot = [x[0] for x in lat]
        dur = [x[1] for x in lat]
        summary["warm"] = {
            "n": len(lat), "clip_s_mean": round(statistics.mean(dur), 2), "clip_s_max": round(max(dur), 2),
            "total_s_mean": round(statistics.mean(tot), 3),
            "total_s_p95": round(sorted(tot)[int(0.95 * (len(tot) - 1))], 3),
            "total_s_max": round(max(tot), 3),
            "acoustic_s_mean": round(statistics.mean(x[2]["acoustic"] for x in lat), 3),
            "gop_s_mean": round(statistics.mean(x[2]["gop"] for x in lat), 3),
            "rtf_mean": round(statistics.mean(t / d for t, d in zip(tot, dur)), 3),
        }
    summary["gop"] = {str(t): {"us": metrics("gop", t, us), "gb_ok_only": metrics("gop", t, gb)} for t in taus}
    summary["free_decode"] = {"us": metrics("free", None, us), "gb_ok_only": metrics("free", None, gb)}
    summary["wall_s"] = round(time.perf_counter() - t_start, 1)
    summary["mem_end"] = _mem()
    if out_json:
        out_json.parent.mkdir(parents=True, exist_ok=True)
        out_json.write_text(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=1),
                            encoding="utf-8")
    return summary


def main() -> None:
    ap = argparse.ArgumentParser(description="Avaliador local de pronúncia (E0)")
    ap.add_argument("--text", help="frase-alvo (o que deveria ter sido dito)")
    ap.add_argument("--wav", help="arquivo de áudio (wav/flac; qualquer taxa, mono ou estéreo)")
    ap.add_argument("--record", type=float, metavar="SEG", help="grava SEG segundos do microfone padrão")
    ap.add_argument("--device", help="microfone do --record (índice ou parte do nome; padrão = do sistema)")
    ap.add_argument("--list-devices", action="store_true", help="lista os dispositivos de áudio e sai")
    ap.add_argument("--bench", action="store_true", help="roda o banco sintético de pron-bench/")
    ap.add_argument("--set", default="dev", choices=sorted(BENCH_SETS), help="conjunto do --bench")
    ap.add_argument("--model", default=A.DEFAULT_MODEL)
    ap.add_argument("--threads", type=int, default=4, help="threads de CPU do torch (padrão 4)")
    ap.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD,
                    help=f"margem (nats) do erro sobre a variante aceitável p/ marcar (padrão {DEFAULT_THRESHOLD})")
    ap.add_argument("--debug", action="store_true")
    ap.add_argument("--int8", action="store_true", help="experimental: quantização dinâmica int8")
    ap.add_argument("--out", help="salva o JSON neste caminho")
    args = ap.parse_args()

    if args.list_devices:
        import sounddevice as sd

        print(sd.query_devices())
        return
    if args.bench:
        name = args.model.split("/")[-1]
        out = Path(args.out) if args.out else BENCH_DIR / f"bench_{args.set}_{name}_t{args.threads}.json"
        summary = bench(args.model, args.threads, [0.0, 1.0, DEFAULT_THRESHOLD, 2.0, 4.0], out, args.set, args.int8)
        print(json.dumps(summary, ensure_ascii=False, indent=1))
        return
    if not args.text:
        ap.error("--text é obrigatório (ou use --bench)")
    if args.record:
        wav = record(args.record, REC_DIR / f"rec_{datetime.now():%Y%m%d_%H%M%S}.wav", args.device)
    elif args.wav:
        wav = Path(args.wav)
    else:
        ap.error("informe --wav ou --record")
    mdl = A.load_model(args.model, args.threads, int8=args.int8)
    res = A.assess(mdl, args.text, A.load_audio(wav), threshold=args.threshold, debug=args.debug)
    res["wav"] = str(wav)
    res["timing_s"]["model_load"] = round(mdl.load_s, 2)
    s = json.dumps(res, ensure_ascii=False, indent=1)
    if args.out:
        Path(args.out).write_text(s, encoding="utf-8")
    print(s)


if __name__ == "__main__":
    main()
