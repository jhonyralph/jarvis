"""Gera os clipes sintéticos do banco de teste da fase E0 (avaliador de pronúncia).

- OpenAI gpt-4o-mini-tts (sotaque americano) para as versões CORRETAS e com ERRO PROPOSITAL de cada
  par de bench_pairs.json, em duas vozes. Só texto sintético é enviado; nenhum áudio do dono.
- Piper en_GB (local, britânico) só para as versões corretas: serve para medir falso alarme quando o
  sotaque do áudio não bate com a referência en-US.

Chave: lida de ~/.jarvis/hub.env (JARVIS_OPENAI_API_KEY) e nunca impressa.

Uso (no venv isolado):
  C:/Users/Jonathan/.jarvis/venvs/pron/Scripts/python.exe -X utf8 gen_bench.py [--out DIR] [--force]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.request
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
JARVIS_HOME = Path(os.environ.get("JARVIS_HOME", Path.home() / ".jarvis"))
DEFAULT_OUT = JARVIS_HOME / "pron-bench"
OPENAI_VOICES = ("coral", "onyx")
INSTRUCTIONS = (
    "Speak in a clear, neutral General American English accent at a natural, moderate pace. "
    "Read the text exactly as written, even if a word looks misspelled."
)


def read_key() -> str:
    key = os.environ.get("JARVIS_OPENAI_API_KEY", "")
    if key:
        return key
    env = JARVIS_HOME / "hub.env"
    for line in env.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line.startswith("JARVIS_OPENAI_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit("JARVIS_OPENAI_API_KEY não encontrada")


def openai_tts(key: str, text: str, voice: str) -> bytes:
    body = json.dumps({
        "model": "gpt-4o-mini-tts",
        "voice": voice,
        "input": text,
        "instructions": INSTRUCTIONS,
        "response_format": "wav",
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://api.openai.com/v1/audio/speech",
        data=body,
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        method="POST",
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001 - relatar e tentar de novo
            print(f"  tentativa {attempt + 1} falhou: {type(e).__name__}", file=sys.stderr)
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"TTS falhou para {text!r}")


def piper_tts(voice, text: str, path: Path) -> None:
    with wave.open(str(path), "wb") as wf:
        voice.synthesize_wav(text, wf)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--no-piper", action="store_true")
    ap.add_argument("--pairs", default="bench_pairs.json", help="arquivo de pares (nesta pasta)")
    ap.add_argument("--voices", default=",".join(OPENAI_VOICES), help="vozes OpenAI separadas por vírgula")
    ap.add_argument("--manifest", default="manifest.json")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    pairs = json.loads((HERE / args.pairs).read_text(encoding="utf-8"))["pairs"]
    voices = [v.strip() for v in args.voices.split(",") if v.strip()]
    key = read_key()
    manifest = []
    for p in pairs:
        for v in voices:
            for variant, text in (("ok", p["target"]), ("err", p["said"])):
                f = out / f"{p['id']}_{variant}_{v}.wav"
                if args.force or not f.exists():
                    f.write_bytes(openai_tts(key, text, v))
                    print("gerado", f.name)
                manifest.append({"id": p["id"], "variant": variant, "voice": f"openai-{v}", "wav": f.name})
    if not args.no_piper:
        model = JARVIS_HOME / "voices" / "en_GB-alan-medium.onnx"
        if model.exists():
            from piper import PiperVoice  # type: ignore

            pv = PiperVoice.load(str(model))
            for p in pairs:
                f = out / f"{p['id']}_ok_piper-en_GB.wav"
                if args.force or not f.exists():
                    piper_tts(pv, p["target"], f)
                    print("gerado", f.name)
                manifest.append({"id": p["id"], "variant": "ok", "voice": "piper-en_GB", "wav": f.name})
        else:
            print("Piper en_GB não encontrado; pulando", file=sys.stderr)
    (out / args.manifest).write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"{len(manifest)} clipes em {out}")


if __name__ == "__main__":
    main()
