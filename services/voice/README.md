# voice service (Hub gateway + optional GPT Realtime)

O Hub é a autoridade da escuta, mas o processo listener pode rodar no próprio Hub ou em um computador
autorizado. Só existe um lease ativo por instalação: o Hub faz a seleção, a transferência com drain e
o failover; o Runner que executa a tarefa é uma configuração independente. Um computador remoto usa
um token dedicado criado no host (`jarvis voice-token`), armazenado no Hub somente como hash e
limitado ao protocolo de voz. Ele não autentica a UI nem recebe o estado das sessões.

O Android foreground também entra nesse contrato de ownership, em vez de manter um segundo listener
concorrente. O listener desta pasta é o caminho para computadores; clientes desktop não selecionados
continuam sendo superfícies manuais (texto/push-to-talk). No telefone, a escuta só existe enquanto o
app está visível; minimizar, bloquear ou perder o lease encerra o serviço nativo.

For the always-on desktop path, the wake decision stays on the Hub machine: its listener only opens a
GPT Realtime turn after it has heard and locally confirmed the bare Portuguese trigger **Jarvis**. The Realtime session is then
authenticated with the OpenAI key loaded by the Hub launcher. If the cloud session is unavailable,
the existing Hub voice delivery remains an explicit operational fallback, with the failure reason
reported to the Hub instead of being confused with a wake or microphone failure.

## Instalação

```bash
npm run install:voice          # macOS/Linux/Windows — escolhe o interpretador e aplica os tetos
npm run install:voice -- --core # só TTS/STT/wake word (pula o que depende de torch)
```

**Python 3.10 a 3.12.** O CI valida a sintaxe em 3.12. Os tetos abaixo não são precaução: foram
verificados resolvendo as wheels contra o PyPI.

| | Mac Intel (x86_64) | Apple Silicon | Windows | Linux |
|---|---|---|---|---|
| 3.10–3.11 | completo | completo | completo | completo |
| 3.12 | completo | completo | completo | **não instala** |
| 3.13 | núcleo OK, **sem** voice id / memória semântica | completo | completo | **não instala** |
| 3.14+ | **não instala** | completo | completo | **não instala** |

`torch` (via resemblyzer) não publica wheel macOS x86_64 desde a **2.2.2** (cp312 é o teto) — em
Python 3.13 Intel não existe nenhuma. `onnxruntime` (via openwakeword) parou o x86_64 na **1.23.2**,
e nenhuma dessas versões cobre cp314 — daí o `piper-tts` sair com `ResolutionImpossible` em 3.14 num
Mac Intel (em arm64 e no Windows existe wheel cp314 e resolve). As wheels x86_64 do onnxruntime
exigem **macOS >= 13** (em Monterey o pip trava na 1.19.2). O teto do **Linux** é outro e mais
baixo: o openwakeword exige `tflite-runtime` só lá, e ele parou na 2.14.0, com wheels até cp311.

Os requirements estão em dois arquivos por causa disso: `requirements.txt` é o núcleo (instala em
qualquer máquina) e `requirements-voiceid.txt` é o ramo que depende de torch, com os tetos presos
por marker de arquitetura. Ver os comentários de cada um.

Fazer à mão também funciona — `npm run install:voice` existe porque esse `pip install` erra de três
jeitos num Mac (não existe binário `pip`, o `python3` do PATH do launchd é o 3.9.6 do Xcode CLT, e
em Intel o Python 3.13+ não resolve):

```bash
pip install -r requirements.txt -r requirements-voiceid.txt   # numa só invocação, ver o comentário
pip install --no-deps 'resemblyzer>=0.1.4'                    # webrtcvad não tem wheel; ver o comentário
python -m piper.download_voices en_GB-alan-medium pt_BR-faber-medium
```

## Hardware e arquitetura

| Máquina | STT | Observação |
|---|---|---|
| Windows/Linux + NVIDIA | `turbo` + `JARVIS_STT_DEVICE=cuda` | ~2 s por fala (medido num Quadro P1000, int8) |
| Mac Apple Silicon | `turbo` em CPU | sem aceleração: o CTranslate2 não tem backend Metal/CoreML |
| Mac Intel (x86_64) | **`JARVIS_STT_MODEL=small`** (ou `base`) | o encoder do turbo roda inteiro na CPU e escala com a duração da fala |

**Nenhum Mac tem CUDA**, e as wheels `nvidia-*` do `requirements.txt` não se aplicam a macOS —
`JARVIS_STT_DEVICE=cpu` é o único valor válido ali. Os números de latência deste arquivo foram
medidos na máquina do dono (Windows + Quadro P1000) e são referência, não garantia.

## TTS — Piper (working)

Voices download to `~/.jarvis/voices/`. Then:

```bash
python piper_tts.py "Good evening, sir."
python piper_tts.py --voice pt_BR-faber-medium "Bom dia, Jonathan."
```

Writes a WAV to `~/.jarvis/out.wav`. Cold call ~1.5s (Python + model load);
a persistent service keeps the model loaded and streams sub-second.

## STT — faster-whisper (working)

Dois caminhos, e vale saber qual está no ar: o **serviço persistente**
`whisper_service.py` é o que o Hub usa, carrega o modelo UMA vez e tem como
default o `deepdml/faster-whisper-large-v3-turbo-ct2` (~1,5 GB, CPU int8, traz
PyAV — sem ffmpeg de sistema). O `whisper_stt.py` é o caminho legado de uma
chamada por utterance, com o modelo `small` (~460 MB). Os dois rodam em CPU; só
Windows/Linux com NVIDIA têm o caminho de GPU (ver **Hardware e arquitetura**).

## Wake trigger + GPT Realtime (working, machine-side)

`wake_listener.py` runs on the Hub machine (native, no phone battery). It uses local VAD plus the Hub's
Portuguese STT to compare the beginning of each speech segment with the configured trigger, captures the following utterance, and
opens a GPT Realtime WebSocket turn. Realtime audio is PCM16 mono at 24 kHz; a `jarvis_request` tool
call is routed back through the Hub, so tasks, history and approvals keep the existing behavior. The
returned PCM audio is sent back to the Hub as WAV and enters the same central TTS queue as every other
response; the listener waits for `tts_played` before opening a continuation. Self-triggering is
suppressed while speaking.

```bash
npm run install:voice                     # local VAD/STT + sounddevice + Hub/Realtime WebSockets
python wake_listener.py                   # Hub must be running (ws://127.0.0.1:4577)
```

By default, say **"Jarvis"** followed by the request. In **Configuração → Voz**, the owner can
enable or disable the fixed Jarvis trigger; the listener uses `custom_stt` (VAD + Hub STT). For the
one-word phrase,
common Portuguese STT variants — `Javis`, `Jervis`, `Djarvis`, `Charvis` and `Jarves` — remain accepted.
The Android APK is a separate native path and its bundled `jarvis.onnx` model also detects **"Jarvis"**;
the PC and Android settings do not train or replace the model at runtime. After the Android wake edge,
the WebView requests a one-shot Hub ticket and `JarvisLive` owns the following microphone/WebRTC
conversation; it does not fall back to the legacy WebView recorder. The Electron/WebView path now
negotiates GPT-Live through the Hub; this Python listener remains the separate legacy desktop wake
transport. Explicit **Ditado · preencher texto**
is the separate foreground recorder action and does not create another always-on listener.

O destino não é inferido pelo listener. O Hub envia a seleção atual em `voice_cfg` e o fluxo usa
`selected_runner_only`; se nenhum Runner estiver selecionado, ou se ele ficar offline, a tarefa falha
explicitamente e não cai no Runner local.

The Hub process reads `~/.jarvis/hub.env`, so configure `OPENAI_API_KEY` there and restart the Hub.
That key is used only by the Hub to create GPT-Live sessions and must not be copied to Electron,
WebView, Android, iOS or a Runner. The wake listener needs its one-time voice token, not the OpenAI
key. For the Hub host, the launcher can use the per-boot `~/.jarvis/wake-token`. For a remote
computer, set the one-time token printed by `jarvis voice-token`:

```bash
export JARVIS_VOICE_TOKEN='token-impresso-uma-vez'
export JARVIS_VOICE_DEVICE_ID='desktop:computador-da-sala'
python wake_listener.py
```

The token handshake is separate from ownership. After registration, authorize the `deviceId` in the
voice settings or with `/voice allow <deviceId>`; only then can the Hub offer a lease. The main
settings expose the selected listener, lease epoch, failover order and health. Android foreground
registration uses the same ownership contract; the APK does not receive an API key and does not
listen while minimized or locked. Physical Android acceptance remains a release check.

Relevant environment: `JARVIS_HUB_WS`, `JARVIS_WAKE_SESSION` (=voice), `OPENAI_API_KEY` or
`JARVIS_OPENAI_API_KEY`, `JARVIS_LIVE_MODEL` (=gpt-live-1.1), `JARVIS_LIVE_VOICE` (=marin),
`JARVIS_LIVE_PROVIDER_IDLE_TIMEOUT_S` (=30), `JARVIS_LIVE_IDLE_TIMEOUT_MS` (=120000),
`JARVIS_LIVE_IDLE_WARNING_MS` (=15000) and `JARVIS_LIVE_SHUTDOWN_GRACE_MS` (=10000) for the
Hub's browser/native GPT-Live path, plus `JARVIS_REALTIME` (=1), `JARVIS_REALTIME_MODEL` (=gpt-realtime-2.1),
`JARVIS_REALTIME_VOICE` (=marin), `JARVIS_REALTIME_TIMEOUT` (=75),
`JARVIS_REALTIME_TOOL_TIMEOUT` (=90), `JARVIS_WAKE_CUSTOM_VERIFY_TIMEOUT` (=4),
`JARVIS_WAKE_CUSTOM_END_SILENCE` (=0.65), `JARVIS_WAKE_VAD` (=0.5), and
`JARVIS_WAKE_LANG` (=pt). Legacy wake-model/phrase settings are migrated to Jarvis and are not
selectable.

**Instant computer commands.** In the Jarvis voice conversation, a phrase that is *entirely* one of
these commands runs on this computer without any AI: time and date, volume ("aumenta o volume",
"volume em 40"), mute, media keys ("pausa a música", "próxima faixa"), lock ("trava o computador") and
opening an installed app ("abre o Spotify", resolved against the Start menu). Anything longer goes to
the AI as usual. `JARVIS_PC_COMMANDS=0` turns it off. "Resumo da manhã" (or the first "bom dia" before
noon) is answered by the Hub the same way.

**Screen reading (Windows, off by default).** The Hub runs as a service and cannot see the desktop, so
the listener does it: `desktop_reader.py` handles one request per process (list windows, read a window's
text through UI Automation, or picture one window). It never clicks or types, never reads password
managers, private windows or the value of password/card/code fields, and refuses the picture while such a
field is visible. Turn it on in Configurações → Fontes; "Testar leitura" shows what would be read without
involving any AI. Needs `comtypes` (`npm run install:voice`). Only the listener on the Hub's own computer
is used.

**Microphone.** By default it opens the Windows default input. `JARVIS_WAKE_DEVICE` (part of the
device name, e.g. `webcam`, or its index) pins one — set it in `~/.jarvis/hub.env`, which the launcher
reads. A microphone that opens but delivers **digital silence** for `JARVIS_WAKE_SILENT_SECS` (=10) is
reported as *no sound* in Configurações (it used to show "ok" while deaf — a muted headset, 2026-10-26);
unless one is pinned, the listener then switches to another microphone with signal, never to a
loopback/"stereo mix" input. Opening the mic has a `JARVIS_WAKE_OPEN_TIMEOUT` (=120 s) deadline: an antivirus asking whether
the app may use the microphone (Kaspersky does this — tick *remember my choice* and allow) or a hung
audio driver blocks the open; past the deadline the listener reports it and exits so the launcher restarts it.

> Realtime still needs a valid OpenAI API key and network access after the local trigger. No audio is
> sent to OpenAI before “Jarvis” is locally accepted; when Realtime is unavailable, the listener
> records `realtime_not_configured`, `realtime_network` or `realtime_protocol` and uses the existing
> Hub voice path. The key remains on the Hub and is never sent to Android or a Runner.

## Voice identification — Resemblyzer (working, multi-user)

Local speaker verification. Each user enrolls a **voiceprint** (a 256-d embedding
averaged over a few short clips), stored under `~/.jarvis/voiceprints/` — nothing
leaves the machine. Every voice utterance is then matched (cosine similarity) to
the enrolled voiceprints: the message is labelled with who spoke, and — if the
gate is on — utterances from **unknown** voices are rejected.

- `speaker_id.py` — Resemblyzer embedding (audio decoded via faster-whisper).
- `voiceprints.py` — enroll / identify / list / delete against the local store.
- `voice_cli.py` — CLI the Hub shells out to (JSON on stdout).

```bash
python voice_cli.py enroll --name jonathan a.wav b.wav c.wav
python voice_cli.py identify utterance.webm      # -> {"name": ..., "score": ...}
python voice_cli.py list
```

Enroll from the web UI: **Configurações → Identificação de voz → Cadastrar minha
voz** (records 3 clips). Toggle "Exigir voz cadastrada" to gate unknown voices.

Env: `JARVIS_VOICEPRINTS` (store dir), `JARVIS_VOICE_THRESHOLD` (=0.75). The wake
listener honours `JARVIS_WAKE_GATE=1` to ignore unrecognized voices.

> Resemblyzer pulls torch (CPU). `webrtcvad` (a Resemblyzer dep) needs
> `pkg_resources`, so setuptools is pinned `<81` — e não tem wheel nenhuma no
> PyPI, por isso o instalador usa o fork `webrtcvad-wheels` e instala o
> resemblyzer com `--no-deps` (ver `requirements-voiceid.txt`).
>
> **Em Mac Intel (x86_64) este recurso exige Python 3.10–3.12**: o torch parou na
> 2.2.2 para essa arquitetura. Com 3.13 o `npm run install:voice` pula este ramo
> e avisa; TTS, STT e wake word seguem funcionando.

## Roadmap

- [x] TTS (Piper)
- [x] STT (faster-whisper)
- [x] local Portuguese wake trigger (bare "Jarvis")
- [x] GPT Realtime audio turn + Hub tool bridge
- [x] voice identification (Resemblyzer, multi-user, optional gate)
- [x] serviço persistente que carrega os modelos uma vez (`whisper_service.py`,
      `piper_service.py`, `embed_service.py` — stdio JSON, não WS)
