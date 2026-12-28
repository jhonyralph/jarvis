## [0.72.2](https://github.com/jhonyralph/jarvis/compare/v0.72.1...v0.72.2) (2026-12-28)


### Bug Fixes

* **terminal:** terminal volta a abrir no macOS ([81e177f](https://github.com/jhonyralph/jarvis/commit/81e177fcbb84a1782b0832e80cc67dda97e1a2dd))

## [0.72.1](https://github.com/jhonyralph/jarvis/compare/v0.72.0...v0.72.1) (2026-12-23)


### Bug Fixes

* **live:** ferramentas só em app que sabe respondê-las e leitura que sobrevive à reconexão ([ff6e834](https://github.com/jhonyralph/jarvis/commit/ff6e8347c89fbb956960bf17a36a67b31a7750db))

# [0.72.0](https://github.com/jhonyralph/jarvis/compare/v0.71.0...v0.72.0) (2026-12-23)


### Features

* **hub:** campo de busca de projetos sempre visível e máquina em cada linha ([d3033da](https://github.com/jhonyralph/jarvis/commit/d3033dad41eda2985e4bd757a436929c8c3885e0))
* **live:** GPT-Live conversa com o Jarvis por ferramentas do Hub ([dd1fc1e](https://github.com/jhonyralph/jarvis/commit/dd1fc1ee48baef0a512b7c4ea6640cc60c6cace6))

# [0.71.0](https://github.com/jhonyralph/jarvis/compare/v0.70.1...v0.71.0) (2026-12-23)


### Features

* **hub:** filtro de projetos com busca na lista de conversas ([f9ff6b6](https://github.com/jhonyralph/jarvis/commit/f9ff6b60cfea03a3641358dbdd2503bcd1fca383))

## [0.70.1](https://github.com/jhonyralph/jarvis/compare/v0.70.0...v0.70.1) (2026-12-22)


### Bug Fixes

* **hub:** arquivar e remover conversa funcionam na visão "todas as máquinas" ([afc38e2](https://github.com/jhonyralph/jarvis/commit/afc38e265b9981cb1f095d159b0a796cfa99e8d6))

# [0.70.0](https://github.com/jhonyralph/jarvis/compare/v0.69.5...v0.70.0) (2026-12-22)


### Features

* **hub:** onda 1 do OpenUltron — Host permitido, redação ampliada, auditoria encadeada, eco e perguntas faladas ([401847e](https://github.com/jhonyralph/jarvis/commit/401847e81959c05e8c61b0f7b3e92fb93c398890))
* **hub:** ondas 2 a 4 do OpenUltron — Gmail, leitura da tela, câmera, comandos do PC e resumo da manhã ([6af707c](https://github.com/jhonyralph/jarvis/commit/6af707c6d0aca2245a8faaceafc1671574d02d7c))

## [0.69.5](https://github.com/jhonyralph/jarvis/compare/v0.69.4...v0.69.5) (2026-12-20)


### Bug Fixes

* **hub:** erro de rede do provedor mostra a causa real (certificado, DNS, timeout) ([08fb294](https://github.com/jhonyralph/jarvis/commit/08fb294cbc8a034da526945ad8351e20d05fdf47))
* **live:** GPT-Live não fica preso em "já existe uma conexão" ([a391aa9](https://github.com/jhonyralph/jarvis/commit/a391aa98f1340f5a9dcd9ece97d52f64df6b8860))

## [0.69.4](https://github.com/jhonyralph/jarvis/compare/v0.69.3...v0.69.4) (2026-12-20)


### Bug Fixes

* **hooks:** pre-push limpa GIT_DIR e afins antes de typecheck e testes ([ebe3c90](https://github.com/jhonyralph/jarvis/commit/ebe3c90164220164b3426e9cf18091e65b3736b0))

## [0.69.3](https://github.com/jhonyralph/jarvis/compare/v0.69.2...v0.69.3) (2026-12-20)


### Bug Fixes

* **framework:** árvore de arquivos mostra só o que existe, sem selo novo/alterado ([bbd8b88](https://github.com/jhonyralph/jarvis/commit/bbd8b888231ef861eef2b5179da061b2a1130c2f))

## [0.69.2](https://github.com/jhonyralph/jarvis/compare/v0.69.1...v0.69.2) (2026-12-20)


### Bug Fixes

* **framework:** argumentos em comando sem $ARGUMENTS e origem dos arquivos inalterados na importação ([30e9a77](https://github.com/jhonyralph/jarvis/commit/30e9a7717626c3637893a751adb3a3f285775672))

## [0.69.1](https://github.com/jhonyralph/jarvis/compare/v0.69.0...v0.69.1) (2026-12-20)


### Bug Fixes

* **framework:** escolher a pasta do import no computador do Hub + textos e erro mais claros ([96d4802](https://github.com/jhonyralph/jarvis/commit/96d48026433857c45cd9e74a33209c542927ce26))

# [0.69.0](https://github.com/jhonyralph/jarvis/compare/v0.68.0...v0.69.0) (2026-12-20)


### Features

* **framework:** apelidos de caminho no jarvis.pack.json e raiz do framework nos comandos ([fdaba63](https://github.com/jhonyralph/jarvis/commit/fdaba6369313b8825867fad840fabc4f07fed5a5))

# [0.68.0](https://github.com/jhonyralph/jarvis/compare/v0.67.0...v0.68.0) (2026-12-20)


### Bug Fixes

* **hub:** browser remoto ocupa o painel no computador + zoom por Ctrl+roda/pinça do touchpad ([6573e6c](https://github.com/jhonyralph/jarvis/commit/6573e6cf5b20815bc94efcac30d5bcd138412344))


### Features

* **i18n:** aplicação inteira em inglês e espanhol (tela, push, desktop e celular) ([e77baf5](https://github.com/jhonyralph/jarvis/commit/e77baf55f8d755f071e795c4f0402340b5388ee4))

# [0.67.0](https://github.com/jhonyralph/jarvis/compare/v0.66.0...v0.67.0) (2026-12-17)


### Features

* **files:** download de arquivos binários em blocos (protocolo do runner v22) ([263d63f](https://github.com/jhonyralph/jarvis/commit/263d63fd59ba1cf28534b46e5b3c7f1d67aee334))
* **hub:** .html abre no próprio celular (modo Página) + pinça no browser remoto ([5e6a11a](https://github.com/jhonyralph/jarvis/commit/5e6a11a8d5815bc733a32e910d219f51cc74c7ef))

# [0.66.0](https://github.com/jhonyralph/jarvis/compare/v0.65.0...v0.66.0) (2026-12-11)


### Features

* **hub:** anexos de documento viram Markdown (markitdown) + Office não chega mais corrompido ([7520fa8](https://github.com/jhonyralph/jarvis/commit/7520fa8cabf72625226f1ff39a36dd05fc22ed45))

# [0.65.0](https://github.com/jhonyralph/jarvis/compare/v0.64.3...v0.65.0) (2026-12-10)


### Features

* **hub:** segredos fora das IAs, travas de rotina e auditoria com iniciador ([5821b67](https://github.com/jhonyralph/jarvis/commit/5821b67698d9c372b08732abf17c7efcde1f08fa))

## [0.64.3](https://github.com/jhonyralph/jarvis/compare/v0.64.2...v0.64.3) (2026-12-09)


### Bug Fixes

* **ios:** use imported media stream API ([b479cb7](https://github.com/jhonyralph/jarvis/commit/b479cb7c3217ebcd71be4a6c52ff580abf1cc540))

## [0.64.2](https://github.com/jhonyralph/jarvis/compare/v0.64.1...v0.64.2) (2026-12-09)


### Bug Fixes

* **ios:** align Live runtime with WebRTC pod API ([06c64fb](https://github.com/jhonyralph/jarvis/commit/06c64fbdd464c6e936c332d3f84a58817f0b28cc))

## [0.64.1](https://github.com/jhonyralph/jarvis/compare/v0.64.0...v0.64.1) (2026-12-09)


### Bug Fixes

* **browser:** retain Chrome pid during shutdown ([f3c26f8](https://github.com/jhonyralph/jarvis/commit/f3c26f8d89c2d264f639430cf5cd54af9cc91929))
* **ci:** repair iOS build and Chrome cleanup ([e4f959f](https://github.com/jhonyralph/jarvis/commit/e4f959f11e023e8b7a5ca8086235a3f2d40c4b16))

# [0.64.0](https://github.com/jhonyralph/jarvis/compare/v0.63.1...v0.64.0) (2026-12-09)


### Bug Fixes

* **mobile:** improve Live diagnostics and APK versioning ([9d4d15a](https://github.com/jhonyralph/jarvis/commit/9d4d15ab0714100a9f06d08d255623e5f83067aa))
* **mobile:** prioritize terminal over explorer ([29217a1](https://github.com/jhonyralph/jarvis/commit/29217a1877902378c0cdc391ce65d3cf87cffb20))


### Features

* **live:** centralize audio focus and idle failover ([fa35d1b](https://github.com/jhonyralph/jarvis/commit/fa35d1b90979e8302d43c52bc05dd2ed2327b5e7))

## [0.63.1](https://github.com/jhonyralph/jarvis/compare/v0.63.0...v0.63.1) (2026-12-08)


### Bug Fixes

* **voice:** route Android wake to native Live ([d1877af](https://github.com/jhonyralph/jarvis/commit/d1877afc09d10381dace1eb889d33a987c75312b))

# [0.63.0](https://github.com/jhonyralph/jarvis/compare/v0.62.3...v0.63.0) (2026-12-08)


### Features

* **voice:** enforce Jarvis-only wake trigger ([f2e92ec](https://github.com/jhonyralph/jarvis/commit/f2e92ec9a7b81561c2e982eba1c6f5b0ea6c05ea))

## [0.62.3](https://github.com/jhonyralph/jarvis/compare/v0.62.2...v0.62.3) (2026-12-08)


### Bug Fixes

* **voice:** honor configured wake phrase and repair mobile live ([4427fa0](https://github.com/jhonyralph/jarvis/commit/4427fa04fcdd1cc39161a873579be6826ac38105))

## [0.62.2](https://github.com/jhonyralph/jarvis/compare/v0.62.1...v0.62.2) (2026-12-07)


### Bug Fixes

* **hub:** clarify listener status and settings context ([ab578fe](https://github.com/jhonyralph/jarvis/commit/ab578fe3ca50d3e54e7ccb0022da7f05e064d3fc))

## [0.62.1](https://github.com/jhonyralph/jarvis/compare/v0.62.0...v0.62.1) (2026-12-07)


### Bug Fixes

* **windows:** install wake listener with Hub ([29e51c6](https://github.com/jhonyralph/jarvis/commit/29e51c6407e292fc265587b070de5c7bc09be3bd))

# [0.62.0](https://github.com/jhonyralph/jarvis/compare/v0.61.2...v0.62.0) (2026-12-07)


### Features

* **mobile:** add GPT Live voice sessions ([409c407](https://github.com/jhonyralph/jarvis/commit/409c4078116e1db7f671c21aa9dff39fde82818d))

## [0.61.2](https://github.com/jhonyralph/jarvis/compare/v0.61.1...v0.61.2) (2026-12-07)


### Bug Fixes

* **android:** make foreground listener failures visible ([044ee5f](https://github.com/jhonyralph/jarvis/commit/044ee5f3343784affdc6f371b6064ee953d74105))

## [0.61.1](https://github.com/jhonyralph/jarvis/compare/v0.61.0...v0.61.1) (2026-12-06)


### Bug Fixes

* **android:** expose lifecycle callback publicly ([b04faf9](https://github.com/jhonyralph/jarvis/commit/b04faf93aba6cec9c97e8a631aefb0f299463d14))

# [0.61.0](https://github.com/jhonyralph/jarvis/compare/v0.60.10...v0.61.0) (2026-12-06)


### Features

* **voice:** add listener ownership and hybrid orchestrator ([c9cd4cb](https://github.com/jhonyralph/jarvis/commit/c9cd4cb7baff76819aa26107738cebfba7586c91))
* **voice:** centralize listener ownership and orchestrator ([37d7435](https://github.com/jhonyralph/jarvis/commit/37d7435a0c6e0e81241d53638957a21887fe6a6d))
* **voice:** integrate listener ownership and hybrid orchestrator ([9bed38c](https://github.com/jhonyralph/jarvis/commit/9bed38c92eed3a449b32f7c7c60e9111dd1a1f66))

## [0.60.10](https://github.com/jhonyralph/jarvis/compare/v0.60.9...v0.60.10) (2026-12-06)


### Bug Fixes

* **android:** replace speech recognizer wake loop ([1b59235](https://github.com/jhonyralph/jarvis/commit/1b592356c01cb1e31a08d3734b4793a0e6f23458))
* **android:** use continuous local wake-word detection ([d9ef745](https://github.com/jhonyralph/jarvis/commit/d9ef745ca9e781dcb0b20528fbc4ed3f11dace76))

## [0.60.9](https://github.com/jhonyralph/jarvis/compare/v0.60.8...v0.60.9) (2026-12-06)


### Bug Fixes

* **android:** keep wake recognizer session segmented ([29c97c4](https://github.com/jhonyralph/jarvis/commit/29c97c4d8583897e448e3b8102b5257a1de8b1f9))
* **android:** prevent wake recognizer restart noise ([aed2009](https://github.com/jhonyralph/jarvis/commit/aed20099c1ad0fe7d7160b2ca8de539ba5fcec1a))

## [0.60.8](https://github.com/jhonyralph/jarvis/compare/v0.60.7...v0.60.8) (2026-12-06)


### Bug Fixes

* **android:** add wake listener diagnostics ([b80d04c](https://github.com/jhonyralph/jarvis/commit/b80d04cd59655729d4049da457e17987eb5a23df))

## [0.60.7](https://github.com/jhonyralph/jarvis/compare/v0.60.6...v0.60.7) (2026-12-06)


### Bug Fixes

* **mobile:** silence Android wake listener ([0355bac](https://github.com/jhonyralph/jarvis/commit/0355bac11be2643711101a3068c6223bb8ec1449))

## [0.60.6](https://github.com/jhonyralph/jarvis/compare/v0.60.5...v0.60.6) (2026-12-06)


### Bug Fixes

* **voice:** stabilize Portuguese Android wake ([bb656f8](https://github.com/jhonyralph/jarvis/commit/bb656f84abbc47febf8ff4118bdd8931484f096f))

## [0.60.5](https://github.com/jhonyralph/jarvis/compare/v0.60.4...v0.60.5) (2026-12-05)


### Bug Fixes

* **mobile:** proxy realtime WebRTC handshake through Hub ([160d41e](https://github.com/jhonyralph/jarvis/commit/160d41ee5494e19df308f3557a3d93edde7e5e5a))

## [0.60.4](https://github.com/jhonyralph/jarvis/compare/v0.60.3...v0.60.4) (2026-12-05)


### Bug Fixes

* **mobile:** stop wake listener after detection ([417b359](https://github.com/jhonyralph/jarvis/commit/417b359c3015cf03d7cb28726b4b951c00582716))

## [0.60.3](https://github.com/jhonyralph/jarvis/compare/v0.60.2...v0.60.3) (2026-12-05)


### Bug Fixes

* **mobile:** stabilize Android wake microphone ([7c0e7d0](https://github.com/jhonyralph/jarvis/commit/7c0e7d0d67ec359c35c46ed352e9f76b8f9b73ed))

## [0.60.2](https://github.com/jhonyralph/jarvis/compare/v0.60.1...v0.60.2) (2026-12-05)


### Bug Fixes

* **mobile:** restore native bridge for remote Hub ([ae215ef](https://github.com/jhonyralph/jarvis/commit/ae215eff43b9d99d4daf00bb07543eae703d2518))

## [0.60.1](https://github.com/jhonyralph/jarvis/compare/v0.60.0...v0.60.1) (2026-12-05)


### Bug Fixes

* **mobile:** use stable Android release signing ([e6d5698](https://github.com/jhonyralph/jarvis/commit/e6d569866c916788f0b301655acafab1c3e06cd9))

# [0.60.0](https://github.com/jhonyralph/jarvis/compare/v0.59.2...v0.60.0) (2026-12-05)


### Bug Fixes

* **files:** speed up explorer and show session projects ([b50b8f3](https://github.com/jhonyralph/jarvis/commit/b50b8f30d7ad2e1f1dc58c39c1d92fdc4ff87758))
* **hub:** improve mobile composer footer ([a2f161c](https://github.com/jhonyralph/jarvis/commit/a2f161c93f306e78960d5d5e8c6415a6b230bcbc))
* **hub:** keep modal actions above workspace panels ([6f08e5f](https://github.com/jhonyralph/jarvis/commit/6f08e5fe3d2a6b6a90d556a1dc25e7e44cf86411))
* **hub:** open terminal workspace directly ([b4bc096](https://github.com/jhonyralph/jarvis/commit/b4bc09639dc8cd63f711fd789f5dadfb6e52a188))
* **settings:** restore scrolling and Gemini model validation ([9cf1f2b](https://github.com/jhonyralph/jarvis/commit/9cf1f2b3c5af2e9c020e3058fafdf5d65cc86098))


### Features

* **files:** add navigable explorer window ([b737f2e](https://github.com/jhonyralph/jarvis/commit/b737f2e87e9800f2675d8f7b0e65ef5fa3cec2e4))
* **hub:** add terminal machine tabs and Android controls ([97da57b](https://github.com/jhonyralph/jarvis/commit/97da57b631c2028967cd8cda58cb04599d19dd35))

## [0.59.2](https://github.com/jhonyralph/jarvis/compare/v0.59.1...v0.59.2) (2026-12-05)


### Bug Fixes

* **web:** restore history list scrolling ([a98b490](https://github.com/jhonyralph/jarvis/commit/a98b4900066edb4d959b9ef7fafeb62d1a7e24e2))

## [0.59.1](https://github.com/jhonyralph/jarvis/compare/v0.59.0...v0.59.1) (2026-12-05)


### Bug Fixes

* **mobile:** align Android Kotlin toolchain ([966dcb9](https://github.com/jhonyralph/jarvis/commit/966dcb97269b3ac16b259b56632571f084ef634e))

# [0.59.0](https://github.com/jhonyralph/jarvis/compare/v0.58.0...v0.59.0) (2026-12-05)


### Bug Fixes

* normalize Windows browser and Git paths ([8553a7e](https://github.com/jhonyralph/jarvis/commit/8553a7e3b96f7d876af0a1117f6b6a5e29651a4f))
* protect browser profile handoff from stale hosts ([3e7344c](https://github.com/jhonyralph/jarvis/commit/3e7344ca0032a11ea4176158778fbbc3f4595f03))


### Features

* add workspace explorer and provider validation ([f4fcb6e](https://github.com/jhonyralph/jarvis/commit/f4fcb6e12e7067ae07cd65f323aac5ab52f80e9b))
* **hub:** aplica redesign visual transversal ([9e96244](https://github.com/jhonyralph/jarvis/commit/9e9624432bc61ebbb3795834fed0b5c7a6b7e950))
* **hub:** repagina cockpit e configuracoes ([1b6e88a](https://github.com/jhonyralph/jarvis/commit/1b6e88a45b1a1b7b226f4d8c4ec0927519e2e5df))
* **voice:** add GPT Realtime across desktop web and Android ([0bef679](https://github.com/jhonyralph/jarvis/commit/0bef6798677bd250935a5cb1f2a8928f83afca0a))

# [0.58.0](https://github.com/jhonyralph/jarvis/compare/v0.57.0...v0.58.0) (2026-12-03)


### Features

* **noticias:** radar de noticias por tema com triagem, resumo com fontes e aba Noticias (NEWS-00 N1) ([322358b](https://github.com/jhonyralph/jarvis/commit/322358bc888c4525aad12dd9e2b3f341d79a3ac5))

# [0.57.0](https://github.com/jhonyralph/jarvis/compare/v0.56.3...v0.57.0) (2026-12-03)


### Bug Fixes

* **rotinas:** aviso chega a todos os aparelhos do dono e rotina sem dono para de fingir que rodou ([8ce3f89](https://github.com/jhonyralph/jarvis/commit/8ce3f89fc9691083707d8edc7121122bcef84859))
* **voz:** Hey Jarvis volta a responder e transcricao para de atrasar (V0) ([cec0255](https://github.com/jhonyralph/jarvis/commit/cec02552c241789351e30c12997757e53b76e7fb))


### Features

* **ingles:** prova local de avaliacao de pronuncia (E0) ([8273c82](https://github.com/jhonyralph/jarvis/commit/8273c82be4a0f6138400cb2cb7a5851366c82779))
* **voz:** Hey Jarvis em camadas contra disparo falso ([963abcf](https://github.com/jhonyralph/jarvis/commit/963abcf4b214ac2abcdb9b491a567ff6ef3664c5))

## [0.56.3](https://github.com/jhonyralph/jarvis/compare/v0.56.2...v0.56.3) (2026-11-24)


### Bug Fixes

* **web:** show why an invite/claim code was rejected ([d14125e](https://github.com/jhonyralph/jarvis/commit/d14125e745cd5bd63be242cbc2e7b965dc6c77a1))

## [0.56.2](https://github.com/jhonyralph/jarvis/compare/v0.56.1...v0.56.2) (2026-11-24)


### Bug Fixes

* **mobile:** unblock the Swift type checker on the busy-intervals result ([fffe599](https://github.com/jhonyralph/jarvis/commit/fffe5991a8a16098d766e2ec78a1773591cb5a48))

## [0.56.1](https://github.com/jhonyralph/jarvis/compare/v0.56.0...v0.56.1) (2026-11-24)


### Bug Fixes

* **mobile:** make the JarvisContext iOS plugin compile ([868edbe](https://github.com/jhonyralph/jarvis/commit/868edbed00f6c891464934319eaf4b47764a74f9))

# [0.56.0](https://github.com/jhonyralph/jarvis/compare/v0.55.0...v0.56.0) (2026-11-23)


### Features

* **mobile:** ship Android and iOS (TestFlight) builds from every release ([5219c9e](https://github.com/jhonyralph/jarvis/commit/5219c9e36135c4faaeff23ac63e0c62565a6090b))

# [0.55.0](https://github.com/jhonyralph/jarvis/compare/v0.54.0...v0.55.0) (2026-11-18)


### Bug Fixes

* **conversation:** bound inbox payloads and avoid hidden panel rendering ([222fc7e](https://github.com/jhonyralph/jarvis/commit/222fc7e6d1291d4335e0d2744b1ef1af4759eb26))
* **core:** redact GitHub tokens and every private key kind in execution text ([4bf0286](https://github.com/jhonyralph/jarvis/commit/4bf0286f537ca5cfb9965ef9cf282a1701c0a90c)), closes [#2](https://github.com/jhonyralph/jarvis/issues/2)
* **core:** refuse routine intervals that one cron line cannot express ([74e39c2](https://github.com/jhonyralph/jarvis/commit/74e39c2c5367590de7ed463bd53bde877d454cc4)), closes [#3](https://github.com/jhonyralph/jarvis/issues/3)
* **hub:** make the auth brute-force lockout escalate and stop trusting a spoofable client IP ([53e73be](https://github.com/jhonyralph/jarvis/commit/53e73be4558580833b359f2c370e977fcce3532b))
* **hub:** stop cross-session search from hijacking chat messages ([3bde9f7](https://github.com/jhonyralph/jarvis/commit/3bde9f77dd14a8f5b211df056952bfeb17aeb1e2))


### Features

* **search:** index cross-session search with SQLite FTS5 in a worker ([5517bf7](https://github.com/jhonyralph/jarvis/commit/5517bf72bbe8f23e1b1232038a411d5ec6fd33fb))

# [0.54.0](https://github.com/jhonyralph/jarvis/compare/v0.53.3...v0.54.0) (2026-11-04)


### Features

* **voice:** add durable conversation and task recovery ([b364aa1](https://github.com/jhonyralph/jarvis/commit/b364aa19b5ba3c9698d37e5991bdf1f91736dbd6))

## [0.53.3](https://github.com/jhonyralph/jarvis/compare/v0.53.2...v0.53.3) (2026-11-04)


### Bug Fixes

* **codex:** restore file activity from current rollout events ([eee7bf5](https://github.com/jhonyralph/jarvis/commit/eee7bf50e911ebb52a20afebba78490f57163b5b))
* **history:** recover interrupted Codex and Claude turns ([21592d2](https://github.com/jhonyralph/jarvis/commit/21592d26f3544052659ec2c478cf48e6cf92ae62))
* **stability:** prevent Chromium logon failures and unblock Hub I/O ([534f9d9](https://github.com/jhonyralph/jarvis/commit/534f9d908b976f46aaf0d63813fa2d8c563059a8))

## [0.53.2](https://github.com/jhonyralph/jarvis/compare/v0.53.1...v0.53.2) (2026-11-04)


### Bug Fixes

* **claude:** instrucao injetada nao diz mais que tarefas em 2o plano morrem ao fim do turno ([5023065](https://github.com/jhonyralph/jarvis/commit/5023065edd17c7d9dd831c71b37ad82a53ce154d))
* **claude:** workflow, Monitor e comando em 2o plano nao sao mais derrubados 60 s apos a resposta ([e1ffa22](https://github.com/jhonyralph/jarvis/commit/e1ffa221a6bddcebd5d0b1c611baac5bf18a55ba))

## [0.53.1](https://github.com/jhonyralph/jarvis/compare/v0.53.0...v0.53.1) (2026-11-03)


### Bug Fixes

* **agentes:** instrucao proibe `find /` no Git Bash do Windows ([344263f](https://github.com/jhonyralph/jarvis/commit/344263f5a3716356edee70f5dfc0b9b3b3601c9b))

# [0.53.0](https://github.com/jhonyralph/jarvis/compare/v0.52.0...v0.53.0) (2026-11-03)


### Features

* **editor:** editar Markdown no formato de visualizacao (pre-visualizacao ao vivo) ([324c1a1](https://github.com/jhonyralph/jarvis/commit/324c1a1ec4b25967e75051a67e601e47be8b6840))
* **web:** botao PNG da tabela copia a imagem para a area de transferencia ([b289ac3](https://github.com/jhonyralph/jarvis/commit/b289ac3fdf5d754e40acbaf62129dd7e93179d50))

# [0.52.0](https://github.com/jhonyralph/jarvis/compare/v0.51.3...v0.52.0) (2026-11-03)


### Features

* **web:** texto quebra a linha e blocos/tabelas ganham "expandir" ([35f96e8](https://github.com/jhonyralph/jarvis/commit/35f96e86dc387150b926ee5c755683113b6ada15))

## [0.51.3](https://github.com/jhonyralph/jarvis/compare/v0.51.2...v0.51.3) (2026-11-03)


### Bug Fixes

* **hub:** busca e abrir sessao nativa nao congelam mais o Hub ([d5ba0e2](https://github.com/jhonyralph/jarvis/commit/d5ba0e2cb045888c378b3eed2d90a73a2c5273d2))

## [0.51.2](https://github.com/jhonyralph/jarvis/compare/v0.51.1...v0.51.2) (2026-10-29)


### Bug Fixes

* **update:** aviso do git no stderr nao derruba mais o update das maquinas Windows ([ba3c6f7](https://github.com/jhonyralph/jarvis/commit/ba3c6f703011fbf9d026fe9219185e3758b40cee))

## [0.51.1](https://github.com/jhonyralph/jarvis/compare/v0.51.0...v0.51.1) (2026-10-29)


### Bug Fixes

* **uso:** limites do plano do Claude param de dar "erro ao consultar o provedor" ([883d72a](https://github.com/jhonyralph/jarvis/commit/883d72a11f5bed39547b4216439f0301b27959ee))

# [0.51.0](https://github.com/jhonyralph/jarvis/compare/v0.50.0...v0.51.0) (2026-10-28)


### Features

* **voz:** "Hey Jarvis" na vez de uma sessao de outra maquina responde a ela ([e2a911e](https://github.com/jhonyralph/jarvis/commit/e2a911eaebcb0da9d437e99fe0111d4c201ea8e0))
* **voz:** continuacao da fala entra no turno do Claude em andamento, sem interromper ([7f02988](https://github.com/jhonyralph/jarvis/commit/7f029883f6e50810b786b16e3c09d9f56791dc53))
* **voz:** listener do PC entra na fila de fala - janela de resposta e "Hey Jarvis" interrompendo ([efd19e0](https://github.com/jhonyralph/jarvis/commit/efd19e05064245bb9a5743d86c09420568969f6c))

# [0.50.0](https://github.com/jhonyralph/jarvis/compare/v0.49.4...v0.50.0) (2026-10-28)


### Bug Fixes

* **testes:** e2e de atualizacao usa portas novas a cada inicio; recolhimento do Chrome pega filhos tardios ([f7ec7b7](https://github.com/jhonyralph/jarvis/commit/f7ec7b763f49c9ce679d79a6e9f832d5e342eac2))


### Features

* **capacidade:** CAP-01 F1 - medicao continua da maquina, sem mudar comportamento ([484e40b](https://github.com/jhonyralph/jarvis/commit/484e40b8a58c2665bbaf40a196967e1da8ab698c))


### Performance Improvements

* **store:** historico das sessoes lido sob demanda (boot ~51 s -> 2 ms) ([354f63c](https://github.com/jhonyralph/jarvis/commit/354f63c20c375aae8d57710e11b292356c61f92d))
* **voz:** servicos de voz deixam de reservar ~3 GB de memoria comprometida ([b3c4a0f](https://github.com/jhonyralph/jarvis/commit/b3c4a0f9a3268007792c3544c423bf9f968658de))

## [0.49.4](https://github.com/jhonyralph/jarvis/compare/v0.49.3...v0.49.4) (2026-10-28)


### Bug Fixes

* **hub:** boot nao abre mais os ~4.400 journals de execucao (indice de boot) ([e031112](https://github.com/jhonyralph/jarvis/commit/e0311120d4993a8d408d1629d9ebe8f31620fa10))

## [0.49.3](https://github.com/jhonyralph/jarvis/compare/v0.49.2...v0.49.3) (2026-10-28)


### Bug Fixes

* **claude:** agentes em segundo plano nao sao mais cortados aos 10 minutos ([05a4e85](https://github.com/jhonyralph/jarvis/commit/05a4e8594bcee4a1c0f2c1aae5d53fb4779fd8ec))
* **hub:** lista de sessoes nativas nao trava mais o Hub (relida em segundo plano) ([69715db](https://github.com/jhonyralph/jarvis/commit/69715db1725762908518cc591133b95fd5bc0693))

## [0.49.2](https://github.com/jhonyralph/jarvis/compare/v0.49.1...v0.49.2) (2026-10-28)


### Bug Fixes

* **web:** PNG da tabela sai inteira, sem cortar a direita e embaixo ([51a0958](https://github.com/jhonyralph/jarvis/commit/51a0958877fb8961065ebf6c6ca009d28744e19a))

## [0.49.1](https://github.com/jhonyralph/jarvis/compare/v0.49.0...v0.49.1) (2026-10-28)


### Bug Fixes

* **voz:** tela nao fica "ouvindo" para sempre depois do "Hey Jarvis" ([fe7265f](https://github.com/jhonyralph/jarvis/commit/fe7265f8225bebd81f327a89858e9907bdf28663))

# [0.49.0](https://github.com/jhonyralph/jarvis/compare/v0.48.0...v0.49.0) (2026-10-27)


### Features

* **voz:** resposta em ate 3,5 s com o microfone seguindo aberto + logs do fluxo ([b6877ec](https://github.com/jhonyralph/jarvis/commit/b6877ec3d021b816065182e442f8061d49527fd2))

# [0.48.0](https://github.com/jhonyralph/jarvis/compare/v0.47.0...v0.48.0) (2026-10-27)


### Features

* **voz:** fala longa tolera gole d'agua e tosse; continuacao cortada vira um pedido so ([1723707](https://github.com/jhonyralph/jarvis/commit/17237074a460ff74007b5a683c21e0dc80ce5e44))

# [0.47.0](https://github.com/jhonyralph/jarvis/compare/v0.46.0...v0.47.0) (2026-10-27)


### Features

* **voz:** "Hey Jarvis" do PC termina a fala sozinho, sem limite de duracao ([8fb852d](https://github.com/jhonyralph/jarvis/commit/8fb852d2c298c145811237b1c7a15d94e0397029))

# [0.46.0](https://github.com/jhonyralph/jarvis/compare/v0.45.0...v0.46.0) (2026-10-27)


### Features

* **voz:** sinal sonoro quando o "Hey Jarvis" e ouvido ([8ad0d18](https://github.com/jhonyralph/jarvis/commit/8ad0d18d5a49d49edbf9a337a9bfc211dba69518))

# [0.45.0](https://github.com/jhonyralph/jarvis/compare/v0.44.1...v0.45.0) (2026-10-27)


### Features

* **voz:** fila unica de fala - uma fala por vez, no aparelho certo (VOZ-01 F1) ([f007d95](https://github.com/jhonyralph/jarvis/commit/f007d9592e0100f5a56ea3fc9699afaefcbf9c70))

## [0.44.1](https://github.com/jhonyralph/jarvis/compare/v0.44.0...v0.44.1) (2026-10-27)


### Bug Fixes

* **voz:** prazo de abrir o microfone sobe para 120 s e cita o antivirus ([d82b102](https://github.com/jhonyralph/jarvis/commit/d82b102fc3e6d75c7c82a25748a8e6379b093eb7))

# [0.44.0](https://github.com/jhonyralph/jarvis/compare/v0.43.3...v0.44.0) (2026-10-27)


### Bug Fixes

* **hub:** guarda deixa de reiniciar um Hub que ja se recuperou da trava ([bad9f0a](https://github.com/jhonyralph/jarvis/commit/bad9f0a65a7560114d864025a16be64c343efe89))
* **voz:** "Hey Jarvis" deixa de ficar surdo com microfone mudo e de travar no driver ([ff0352e](https://github.com/jhonyralph/jarvis/commit/ff0352e90e6ae69011f644108e81cfbfc89a92c8))


### Features

* **hub:** flagra onde o event loop trava, com a pilha da thread principal ([ee7a406](https://github.com/jhonyralph/jarvis/commit/ee7a40662ff02a342be59c77f05ba0e8edeaabd9))

## [0.43.3](https://github.com/jhonyralph/jarvis/compare/v0.43.2...v0.43.3) (2026-10-26)


### Bug Fixes

* **maquinas:** remove o VS Code (code-server) do lado das maquinas ([a891379](https://github.com/jhonyralph/jarvis/commit/a891379861fab070080f6205390879caaa35ce76))

## [0.43.2](https://github.com/jhonyralph/jarvis/compare/v0.43.1...v0.43.2) (2026-10-26)


### Bug Fixes

* **editor:** tira a opcao do VS Code da interface; editar acontece dentro do Jarvis ([1818088](https://github.com/jhonyralph/jarvis/commit/1818088d07e10bd34cb1173c24567fc280bcb643))
* **testes:** suite deixa de travar e de falhar por falta de memoria na maquina ([ae1c713](https://github.com/jhonyralph/jarvis/commit/ae1c7137d972a3a482665f2cacf8506419224185))

## [0.43.1](https://github.com/jhonyralph/jarvis/compare/v0.43.0...v0.43.1) (2026-10-23)


### Bug Fixes

* **editor:** o botao do cabecalho abre o Editor dentro do Jarvis; VS Code vira link secundario ([e6b8206](https://github.com/jhonyralph/jarvis/commit/e6b820615d39cb79a9ede3742141298981ae8b23))

# [0.43.0](https://github.com/jhonyralph/jarvis/compare/v0.42.0...v0.43.0) (2026-10-23)


### Bug Fixes

* **hub:** Hub volta sozinho quando a conta do servico trava (INC-04) ([bebb442](https://github.com/jhonyralph/jarvis/commit/bebb4426cd6a7006fc9bb723d7c488e23970493d))


### Features

* **editor:** editar ocupa a area principal e o chat fica a uma aba de distancia ([c04add3](https://github.com/jhonyralph/jarvis/commit/c04add312dc9d0e43b17b750fb41d83f11a682c0))

# [0.42.0](https://github.com/jhonyralph/jarvis/compare/v0.41.0...v0.42.0) (2026-10-23)


### Bug Fixes

* **agentes:** turno do Claude nao morre em 60 s e custo/contexto deixam de inflar (JRV-42) ([a2b95ef](https://github.com/jhonyralph/jarvis/commit/a2b95efc5f01454a96ba9860e0a5c987256b3667))
* **hub:** leitura de transcript com teto e Hub sai limpo quando o event loop trava (INC-03) ([8d0e900](https://github.com/jhonyralph/jarvis/commit/8d0e90070baa16cce6e8270e39108ac8e4c6cba0))


### Features

* **maquinas:** browser remoto, IA no browser, editor e VS Code de cada maquina (BRW-IDE-00 F1-F4) ([fcd84ca](https://github.com/jhonyralph/jarvis/commit/fcd84ca8606b39e9a12b8851a0f06bb8742c4948))

# [0.41.0](https://github.com/jhonyralph/jarvis/compare/v0.40.0...v0.41.0) (2026-10-22)


### Features

* **voz:** escuta por idioma, fala em trechos, audio sem perda, fim de fala inteligente e pratica de idiomas (VOZ-00 F1-F6) ([d9790a8](https://github.com/jhonyralph/jarvis/commit/d9790a89d87722bc3d3759eaaa2597e43e396118))
* **voz:** mede cada etapa do turno de voz, da ultima fala ao primeiro som (VOZ-00 F0) ([6340677](https://github.com/jhonyralph/jarvis/commit/63406777542c0cbf4abf51a10c6a6460c93d0d62))

# [0.40.0](https://github.com/jhonyralph/jarvis/compare/v0.39.1...v0.40.0) (2026-10-14)


### Bug Fixes

* **decisoes:** cartoes leem o fim da resposta, param de inventar opcoes e viram metrica ([16eb30f](https://github.com/jhonyralph/jarvis/commit/16eb30fcc349bdb1b7c4a42fcdd58cc1474f2348))
* **hub:** Hub deixa de congelar por rollout gigante e volta em 2 min no lugar de 15 ([56e3fb9](https://github.com/jhonyralph/jarvis/commit/56e3fb975b71a98e8afb75e7f9ec2d284e6d4994))


### Features

* **pastas:** seletor aceita endereco digitado ou colado e mostra o erro nele mesmo ([30cfa4c](https://github.com/jhonyralph/jarvis/commit/30cfa4c26301ab6fb9581f921a71e2ae18b95a63))

## [0.39.1](https://github.com/jhonyralph/jarvis/compare/v0.39.0...v0.39.1) (2026-10-13)


### Bug Fixes

* **desktop:** corrige o caminho do log na doc e da um flag explicito para a quarentena ([8cc62f9](https://github.com/jhonyralph/jarvis/commit/8cc62f92aba665b79befbe816ebba34ca8944724))

# [0.39.0](https://github.com/jhonyralph/jarvis/compare/v0.38.0...v0.39.0) (2026-10-13)


### Features

* **desktop:** app grava log em arquivo e o instalador diz por que o icone so pula ([3f8d2a2](https://github.com/jhonyralph/jarvis/commit/3f8d2a2f7e85e844473777db37b96e58fd0c7900))

# [0.38.0](https://github.com/jhonyralph/jarvis/compare/v0.37.2...v0.38.0) (2026-10-13)


### Features

* **mac:** Jarvis instala, atualiza e fala em Mac Intel ([d9fb845](https://github.com/jhonyralph/jarvis/commit/d9fb845c96b74da4da817b11fad7fa5e9b7f1609))

## [0.37.2](https://github.com/jhonyralph/jarvis/compare/v0.37.1...v0.37.2) (2026-10-08)


### Bug Fixes

* **hub:** Hub volta sozinho e o "Hey Jarvis" do PC deixa de ser desarmado por qualquer cliente ([6bc06d7](https://github.com/jhonyralph/jarvis/commit/6bc06d7b68e05e46ead6ce41d7f8cdf57a7f16b0))
* **voz:** listener diz que o Audio do Windows caiu em vez de mostrar erro do WDM-KS ([0487b73](https://github.com/jhonyralph/jarvis/commit/0487b738109042c1f57bdd8ee79e72a7e3fa35f3))

## [0.37.1](https://github.com/jhonyralph/jarvis/compare/v0.37.0...v0.37.1) (2026-09-25)


### Bug Fixes

* **uso:** limites do plano do Codex deixam de sumir quando nada esta rodando ([6fd78de](https://github.com/jhonyralph/jarvis/commit/6fd78de90799b5f6b4ee07b4d99a8eaa54cd9a9e))

# [0.37.0](https://github.com/jhonyralph/jarvis/compare/v0.36.0...v0.37.0) (2026-09-24)


### Features

* **historico:** turno que sumiu volta do transcript do agente ([bd94dbf](https://github.com/jhonyralph/jarvis/commit/bd94dbfba4cfbd079b13b5ee21157a3acf271f4f))

# [0.36.0](https://github.com/jhonyralph/jarvis/compare/v0.35.0...v0.36.0) (2026-09-24)


### Features

* **hub:** turno para de travar no pipe, cancelar preserva o historico e o wake exige segredo local ([9c4222e](https://github.com/jhonyralph/jarvis/commit/9c4222e8876c800436ff3a76364d8759e1b054dd))

# [0.35.0](https://github.com/jhonyralph/jarvis/compare/v0.34.0...v0.35.0) (2026-09-09)


### Bug Fixes

* **limite:** turno concluido para de ser marcado como falha ao bater o limite de sessao ([fa247fb](https://github.com/jhonyralph/jarvis/commit/fa247fb96ff24938a35c04a670bdc2df94561886))
* **trabalhos:** projetar um evento invalido no journal deixa de derrubar o turno no Hub ([f32c3f6](https://github.com/jhonyralph/jarvis/commit/f32c3f67ad12ec38702fba7e6866e9daccb5952e))


### Features

* **maquinas:** Espaco de Solucoes e Debate passam a rodar em qualquer maquina ([8c3776f](https://github.com/jhonyralph/jarvis/commit/8c3776f163d3b58e81e8ff2eedf528d38e05ce22))

# [0.34.0](https://github.com/jhonyralph/jarvis/compare/v0.33.1...v0.34.0) (2026-09-07)


### Bug Fixes

* membro sem máquina, app sem Hub e custo do Codex por modelo ([d1d7e1e](https://github.com/jhonyralph/jarvis/commit/d1d7e1e97b04185256af29014a55f97ef3bc9929))


### Features

* **desktop:** configurar o endereço do Hub dentro do app ([b25fe93](https://github.com/jhonyralph/jarvis/commit/b25fe938b8472bb1345374666fc923b34428baaa))

## [0.33.1](https://github.com/jhonyralph/jarvis/compare/v0.33.0...v0.33.1) (2026-09-03)


### Bug Fixes

* add explicit settings save buttons ([a6ac2da](https://github.com/jhonyralph/jarvis/commit/a6ac2da646e9cc21a304ffa92eb36c5bcabb6aaf))

# [0.33.0](https://github.com/jhonyralph/jarvis/compare/v0.32.0...v0.33.0) (2026-09-03)


### Features

* add fast mode support ([ca57a1a](https://github.com/jhonyralph/jarvis/commit/ca57a1a5e5f0b99477f3f16e704973fb3276634e))

# [0.32.0](https://github.com/jhonyralph/jarvis/compare/v0.31.0...v0.32.0) (2026-08-28)


### Bug Fixes

* **codex:** a varredura de rollouts para de reler 522 MB a cada 750 ms ([97c0062](https://github.com/jhonyralph/jarvis/commit/97c006263f132c272b02837a5f91c83d7c2c8bd5))
* **decisao:** pendencia de decisao para de ficar acesa para sempre ([e6faa6e](https://github.com/jhonyralph/jarvis/commit/e6faa6e7c11284d351e01b41838bd33d0b766851))
* **sessoes:** a lista para de reparsear 417MB, e o composer para de comer o que voce digitou ([3c9eb68](https://github.com/jhonyralph/jarvis/commit/3c9eb68c3dcd400d607afedec4d972658d8cdc51))
* **windows:** o servico do Hub nao subia porque faltava o direito de logon ([cf01e38](https://github.com/jhonyralph/jarvis/commit/cf01e385d0d11627b35c592307eff9f900625a7d))


### Features

* **windows:** Hub e Runner viram servico do Windows, como ja eram no Linux e no mac ([fbddb25](https://github.com/jhonyralph/jarvis/commit/fbddb257098aa299f3c604eff0ffc54ddacde148))

# [0.31.0](https://github.com/jhonyralph/jarvis/compare/v0.30.0...v0.31.0) (2026-08-20)


### Bug Fixes

* **tarefas:** o escopo dos estados é descoberto, não configurado ([493d115](https://github.com/jhonyralph/jarvis/commit/493d115e5e98c1d10a55bf26be8c855232915531))


### Features

* **protocolo:** subsessões nascem na máquina da sessão, não no Hub ([9340674](https://github.com/jhonyralph/jarvis/commit/93406744c59e2fdaa154764350b4b894d32d0dc0))
* **tarefas:** busca paginada e seleção visível no painel do fluxo ([183e45d](https://github.com/jhonyralph/jarvis/commit/183e45d9cf0966e06523d4d77a9b526eabd50f07))
* **tarefas:** modal do board com filtro de estado e paginação ([502c8e2](https://github.com/jhonyralph/jarvis/commit/502c8e20967af98c1da48cd3ec1cecac66b1e76c))

# [0.30.0](https://github.com/jhonyralph/jarvis/compare/v0.29.0...v0.30.0) (2026-08-20)


### Bug Fixes

* **fluxo:** marcar tarefa para de jogar a lista de volta ao topo ([d0dc450](https://github.com/jhonyralph/jarvis/commit/d0dc45068e66a3637216c833c302d9488e3284d7))


### Features

* **tarefas:** estados reais do board, para o filtro falar a língua dele ([7ed9054](https://github.com/jhonyralph/jarvis/commit/7ed9054ee8b6be95952ff3e0708766e80fc440e0))

# [0.29.0](https://github.com/jhonyralph/jarvis/compare/v0.28.3...v0.29.0) (2026-08-20)


### Features

* **tarefas:** fonte provider abre listando, em vez de só buscando ([9ddc02d](https://github.com/jhonyralph/jarvis/commit/9ddc02de2b5534bbd9102e82c0d51968af475d81))

## [0.28.3](https://github.com/jhonyralph/jarvis/compare/v0.28.2...v0.28.3) (2026-08-20)


### Bug Fixes

* **update:** o Hub deixa de mandar máquina andar para trás ([d63b48f](https://github.com/jhonyralph/jarvis/commit/d63b48fd245778a4e40cde140625387950417fb7))

## [0.28.2](https://github.com/jhonyralph/jarvis/compare/v0.28.1...v0.28.2) (2026-08-20)


### Bug Fixes

* **update:** o Hub para de reenviar quando o pedido não anda ([4c4806e](https://github.com/jhonyralph/jarvis/commit/4c4806e684c85a80b14f974683ea49b700b4bb94))

## [0.28.1](https://github.com/jhonyralph/jarvis/compare/v0.28.0...v0.28.1) (2026-08-20)


### Bug Fixes

* **update:** reapontar o alvo é recado, não falha ([a84ab11](https://github.com/jhonyralph/jarvis/commit/a84ab116b83a25ddd437a901fe7197e178e9b219))

# [0.28.0](https://github.com/jhonyralph/jarvis/compare/v0.27.0...v0.28.0) (2026-08-20)


### Bug Fixes

* **framework:** backup de escrita parou de virar conteúdo do framework ([e2f548c](https://github.com/jhonyralph/jarvis/commit/e2f548c889d2b5cbfae0a2ad61ad142ae0fa3dae))
* **update:** a falha do updater aparece na tela, em vez de morar no JSON ([d8d9860](https://github.com/jhonyralph/jarvis/commit/d8d9860c72138c0c3e13e78098b4bea6b1126d24))


### Features

* **fluxo:** a faixa é a única casa do fluxo, e o auto-início deixa de ser invisível ([e0f5c8c](https://github.com/jhonyralph/jarvis/commit/e0f5c8c83d9de8b820e57fd9464b34889c3bb4e2))
* **fluxo:** a gaveta de tarefa para de prometer o que não fazia ([bc0fa79](https://github.com/jhonyralph/jarvis/commit/bc0fa7901ca21edd4a1c1ad495000d603c7718a9))
* **tarefas:** a fonte declarada do projeto passa a servir a IA também ([21e0107](https://github.com/jhonyralph/jarvis/commit/21e0107db54f0cb2354e39b46e164df03e1c9285))
* **tarefas:** a IA de qualquer máquina mexe nas tarefas do projeto DELA ([978c178](https://github.com/jhonyralph/jarvis/commit/978c178ad44b4a8d09fc8400a3b0b29c5de19305))
* **tarefas:** o servidor MCP de uma máquina se configura pela tela ([6f97776](https://github.com/jhonyralph/jarvis/commit/6f977769ad7cdb5bbad1ecd17f227592fd16268f))
* **update:** o Hub entrega o corpo do updater — fim do defeito incorrigível ([16aca20](https://github.com/jhonyralph/jarvis/commit/16aca20d762f4fc6bb257337d1ce309bb2916d4f))

# [0.27.0](https://github.com/jhonyralph/jarvis/compare/v0.26.1...v0.27.0) (2026-08-18)


### Bug Fixes

* **update:** updater do Windows deixa de derrubar a máquina para falhar ([04dc655](https://github.com/jhonyralph/jarvis/commit/04dc6553aac4d5bdd5643aefa5f433f6cf383d00))


### Features

* **tarefas:** Configurações mostra e gerencia conexões, fontes e servidores MCP ([5bcb396](https://github.com/jhonyralph/jarvis/commit/5bcb39685419dabe9212118afc13daf8e470a1de))
* **tarefas:** fonte pelo chat (G), fila da execução (H) e N tarefas → N subsessões (I) ([caf7e2f](https://github.com/jhonyralph/jarvis/commit/caf7e2fa7aaa47ac1c53f4db71db9219c9deb956))
* **tarefas:** fonte única declarada por projeto (D) e fonte MCP na máquina do projeto (E) ([2455057](https://github.com/jhonyralph/jarvis/commit/245505760c9aea357af08ed6e2b6ad2e1fbc35de))

## [0.26.1](https://github.com/jhonyralph/jarvis/compare/v0.26.0...v0.26.1) (2026-08-18)


### Bug Fixes

* **tarefas:** quem lista as tarefas locais é a máquina do projeto ([f27d9b9](https://github.com/jhonyralph/jarvis/commit/f27d9b93773acc6ba7b3926d489cd14e34bb3e3f))

# [0.26.0](https://github.com/jhonyralph/jarvis/compare/v0.25.0...v0.26.0) (2026-08-18)


### Features

* **decisao:** a lista mostra qual sessão parou esperando você ([5da00e8](https://github.com/jhonyralph/jarvis/commit/5da00e8443b1e4d6e4fa1f1b954d14d888b7af91))
* **decisao:** o Hub avisa que a sessão parou esperando decisão ([53e28cf](https://github.com/jhonyralph/jarvis/commit/53e28cf26819041bf0e4a87ea70c0150d08ce3de))

# [0.25.0](https://github.com/jhonyralph/jarvis/compare/v0.24.0...v0.25.0) (2026-08-18)


### Bug Fixes

* **identidade:** o dono é uma pessoa, não um login por aparelho ([ec81a1f](https://github.com/jhonyralph/jarvis/commit/ec81a1f367b67cd0541cc11f65524b8381b1ab38))


### Features

* **fluxo:** o chip 🧭 abre a faixa quando já existe fluxo ativo ([1756954](https://github.com/jhonyralph/jarvis/commit/17569544e3da63db42ac10b38e0fbbbf1f68c1ac))
* **fluxo:** o chip 🧭 vira a única porta de entrada do fluxo ([4af5388](https://github.com/jhonyralph/jarvis/commit/4af5388e7acf4aa8b8487f235d8a2519b4b10ec2))
* **solucoes:** conversar com o debate em andamento e levar o resultado para a IA da sessao ([bca6482](https://github.com/jhonyralph/jarvis/commit/bca648248247b952a2f3e518461356ea7032426d))
* **tarefas:** varredura local vira cache invalidado por assinatura de pasta ([da02240](https://github.com/jhonyralph/jarvis/commit/da02240f7e9859800b96bb92fb05e80ea1f44d64))

# [0.24.0](https://github.com/jhonyralph/jarvis/compare/v0.23.1...v0.24.0) (2026-08-17)


### Bug Fixes

* **fila:** fechar job concluido, TTL que nunca expirava e motivo visivel do encalhe ([9e23707](https://github.com/jhonyralph/jarvis/commit/9e237073a52eb3967a4c674d1c63571f844874bd))
* **framework:** descontar as instrucoes que a MAQUINA ja declara, nao so a IA da vez ([8c12dda](https://github.com/jhonyralph/jarvis/commit/8c12dda545b18c8743c9fafda1fdc65c31313224))
* **solucoes:** nao chamar o juiz do debate depois do cancelamento ([c6d439e](https://github.com/jhonyralph/jarvis/commit/c6d439e464c240af45be957aee15aca91e56efa5))


### Features

* **conexoes:** cofre multi-conta com regra de ouro e ponte MCP por sessao ([86cf0a4](https://github.com/jhonyralph/jarvis/commit/86cf0a4a620f6c9d9eb7ce8e11343cf910fdf401))
* **fluxo:** tarefa de verdade no acompanhamento e multi-tarefa com foco por sessao ([800d903](https://github.com/jhonyralph/jarvis/commit/800d903bcba011fcbe4f4352d7c21232f3858af7))
* **framework:** aplicar instructions.md no turno, descontando o que a IA ja le ([cb62c71](https://github.com/jhonyralph/jarvis/commit/cb62c71534b0f32c997189d6be5a01230ff3241b))
* **framework:** importar de pasta, limpar tudo e fluxo padrao que inicia sozinho ([159cf4d](https://github.com/jhonyralph/jarvis/commit/159cf4d902339bab5e7b721d2361584503eb121f))
* **framework:** padrao de pacote, identidade por metadado e relatorio de conformidade ([c96e73f](https://github.com/jhonyralph/jarvis/commit/c96e73f2a4742c3a8640e81f700f5257880decc0))
* **framework:** projecao declarada e promocao de .md solto a skill ([bd0f06b](https://github.com/jhonyralph/jarvis/commit/bd0f06bede865f3754cb1e2d8b3d132ec8c84e5e))
* **solucoes:** agrupar o debate em um trabalho principal com as rodadas como etapas ([5ce0081](https://github.com/jhonyralph/jarvis/commit/5ce00811cc47a3987d305539bd06d83b4d13f5ee))
* **solucoes:** armar rodada pelo composer e remover o campo de criterios ([6b72f77](https://github.com/jhonyralph/jarvis/commit/6b72f7707d98de7a66e43716bccdd8f5f62cbec1))
* **solucoes:** esconder IA/modelo/esforco com rodada armada e isolar o Conselho ([651b39d](https://github.com/jhonyralph/jarvis/commit/651b39ddab49599cd282455594d0c9e84acd33a6)), closes [councilBtn/#tourneyBtn](https://github.com/jhonyralph/jarvis/issues/tourneyBtn)

## [0.23.1](https://github.com/jhonyralph/jarvis/compare/v0.23.0...v0.23.1) (2026-08-12)


### Bug Fixes

* **framework:** renomear a pasta de definicoes de fluxo para flows/ (workflows/ ja e do usuario) ([d3d2e95](https://github.com/jhonyralph/jarvis/commit/d3d2e959807d6e7996715476fea33a9b1fe6127c))

# [0.23.0](https://github.com/jhonyralph/jarvis/compare/v0.22.3...v0.23.0) (2026-08-12)


### Features

* **framework:** pasta reference/ e import que nao descarta em silencio ([4324590](https://github.com/jhonyralph/jarvis/commit/4324590118f818b4e866e6708a3a08ce73a6e27d))

## [0.22.3](https://github.com/jhonyralph/jarvis/compare/v0.22.2...v0.22.3) (2026-08-12)


### Bug Fixes

* **ui:** colapsar Problemas e Fontes importadas do framework por padrao ([a95c29b](https://github.com/jhonyralph/jarvis/commit/a95c29bd17750be38d09e27804b2649a7aebae53))

## [0.22.2](https://github.com/jhonyralph/jarvis/compare/v0.22.1...v0.22.2) (2026-08-12)


### Bug Fixes

* **claude:** nao fechar subagente assincrono no handshake de lancamento ([f94b36c](https://github.com/jhonyralph/jarvis/commit/f94b36cd1f708e132e27cb858b83fae3f162c444))

## [0.22.1](https://github.com/jhonyralph/jarvis/compare/v0.22.0...v0.22.1) (2026-08-12)


### Bug Fixes

* **jobs:** continuar sessao nativa e nunca falhar calado no background ([#1](https://github.com/jhonyralph/jarvis/issues/1)) ([74702f9](https://github.com/jhonyralph/jarvis/commit/74702f9a8c9281f449f9010a443299065398cb9d))

# [0.22.0](https://github.com/jhonyralph/jarvis/compare/v0.21.1...v0.22.0) (2026-08-12)


### Bug Fixes

* **sessions:** esconder transcript nativo de sessao que trocou de agente ([79c227c](https://github.com/jhonyralph/jarvis/commit/79c227caa2ed6fa7877072b260abf274a9872c85))
* **turn:** nao tratar telemetria normal do provider como erro de limite ([45f7d80](https://github.com/jhonyralph/jarvis/commit/45f7d80603b06bca554ac94fc3f91bffcf868ae8))


### Features

* **permissions:** ponte MCP de aprovacao para o modo manual ([c8f036a](https://github.com/jhonyralph/jarvis/commit/c8f036a8711a53715d81a864a872cb722a6b1e9d))
* **ui:** fluxos como cartoes colapsaveis com a skill de origem ([7ebee16](https://github.com/jhonyralph/jarvis/commit/7ebee16e863592a5ae12f0dd3f7b97eec87aad6d))

## [0.21.1](https://github.com/jhonyralph/jarvis/compare/v0.21.0...v0.21.1) (2026-08-11)


### Bug Fixes

* **queue:** despacho local idempotente — o mesmo item nao roda duas vezes ([cc03ab7](https://github.com/jhonyralph/jarvis/commit/cc03ab7f30855128d28225fda7e188a235594feb))

# [0.21.0](https://github.com/jhonyralph/jarvis/compare/v0.20.0...v0.21.0) (2026-08-11)


### Features

* **workflow:** F1 — detectar o fluxo escrito numa skill, revisar e salvar no framework ([e32d089](https://github.com/jhonyralph/jarvis/commit/e32d0892b7da0edfee38288b3831d210f0749e91))
* **workflow:** F2-F7 — acompanhar a tarefa pelo fluxo, com a IA conduzindo ([b0c7dd5](https://github.com/jhonyralph/jarvis/commit/b0c7dd5f878173a5abe8cec69e92f7bfc783ad69))

# [0.20.0](https://github.com/jhonyralph/jarvis/compare/v0.19.0...v0.20.0) (2026-08-11)


### Bug Fixes

* **commands:** a preferencia do framework decide o homonimo e o menu preserva a origem escolhida ([39ba5d5](https://github.com/jhonyralph/jarvis/commit/39ba5d5656020c596bcc019ef581128114e1b0e0))


### Features

* **framework-catalog:** descobrir skills de plugins/marketplace do Claude e do Codex ([9e5bba5](https://github.com/jhonyralph/jarvis/commit/9e5bba534ef73ab777c538297da93b0382915ff5))


### Performance Improvements

* **persist:** backup só do último estado bom, sem .bak no caminho quente + faxina de órfãos ([c81400c](https://github.com/jhonyralph/jarvis/commit/c81400ca53d76dd2ee363acdd1561691a5aef383))

# [0.19.0](https://github.com/jhonyralph/jarvis/compare/v0.18.1...v0.19.0) (2026-08-11)


### Features

* **framework:** excluir pasta inteira do inventário ([2f75bff](https://github.com/jhonyralph/jarvis/commit/2f75bff1f4446e39da1eb8548e2dff3509105126))
* **permissions:** modos de permissão canônicos por IA + config durável e herança por sessão/projeto (Fases 1–2) ([f445d35](https://github.com/jhonyralph/jarvis/commit/f445d35a1aef0a02b8108a2df796d5d8f6d8cbb7))
* **permissions:** propaga modos de permissão para runners remotos (Fase 2) ([9553241](https://github.com/jhonyralph/jarvis/commit/9553241a6a55e79f491b4e4bf0fbdc097d7f92d4))

## [0.18.1](https://github.com/jhonyralph/jarvis/compare/v0.18.0...v0.18.1) (2026-08-10)


### Bug Fixes

* **background-jobs:** drenar fila encalhada + monitor com navegação/cancelar + limpar ruído do log ([18e40f3](https://github.com/jhonyralph/jarvis/commit/18e40f3e7f3ead96d5cafdd3c72d610a545784c2))

# [0.18.0](https://github.com/jhonyralph/jarvis/compare/v0.17.0...v0.18.0) (2026-08-07)


### Bug Fixes

* **chat:** texto de subagente como markdown intercalado (paridade com chat/Trabalhos) ([6b0264b](https://github.com/jhonyralph/jarvis/commit/6b0264b4ff3afce381ab98ea7dc7efcf92df72ae))


### Features

* **solutions-debate:** debatentes como execução gerenciada (subagentes em Trabalhos) ([87ff69b](https://github.com/jhonyralph/jarvis/commit/87ff69bc8c923523d7b047d703463b556d55d637))
* **solutions:** rascunho por sessão + contador do limite de 20k no Objetivo ([b6230f5](https://github.com/jhonyralph/jarvis/commit/b6230f597575561cde7d8e7e092db53206c24b30))

# [0.17.0](https://github.com/jhonyralph/jarvis/compare/v0.16.0...v0.17.0) (2026-08-07)


### Features

* **solutions-debate:** progresso ao vivo por rodada/IA no chat ([72b6e8b](https://github.com/jhonyralph/jarvis/commit/72b6e8b0e820d3fa70337c2106fe10d29cc87b2e))

# [0.16.0](https://github.com/jhonyralph/jarvis/compare/v0.15.0...v0.16.0) (2026-08-07)


### Bug Fixes

* **framework-scan:** corta falso-positivo em pacotes de doc sem perder o sinal real ([7417558](https://github.com/jhonyralph/jarvis/commit/74175583cd577af9507a6ae79a4d77100619b3ac))


### Features

* **framework-catalog:** catálogo de skills instaladas por IA + fonte native rastreável ([0bf2890](https://github.com/jhonyralph/jarvis/commit/0bf2890dac8f0b759b9e9e7ba78c20a3178f8431))
* **framework): catálogo/auto-update/navegação de problemas + editor com linhas e quebra + modo Debate; fix(ui:** foco preso ao fechar modais ([a0eee65](https://github.com/jhonyralph/jarvis/commit/a0eee65f0d6cd7505e1f69d3ac82772451f1fc34))
* **sessions:** cards de sugestão persistentes + lista agrupada com teto por grupo ([c9aabec](https://github.com/jhonyralph/jarvis/commit/c9aabecf648069548b7e21eb12938937ddb6a3be))
* **solutions-debate:** fundação do modo Debate (prompts, juiz, teto de rodadas) ([f5e3558](https://github.com/jhonyralph/jarvis/commit/f5e3558a4b7e27ded6e39efc373bd5f2829452c9))
* **solutions-debate:** nível de esforço configurável por IA (médio/alto/máximo) ([ba7fe0c](https://github.com/jhonyralph/jarvis/commit/ba7fe0c8f3077a5e4564c0e7492674e6c9f75640))

# [0.15.0](https://github.com/jhonyralph/jarvis/compare/v0.14.1...v0.15.0) (2026-08-06)


### Features

* **framework-ui:** redesenha painel em duas caixas (o que já existe × importar) + feedback por botão ([f6f2b5d](https://github.com/jhonyralph/jarvis/commit/f6f2b5d5c0075a2b20fe3e7bca6692c2eb2add69))

## [0.14.1](https://github.com/jhonyralph/jarvis/compare/v0.14.0...v0.14.1) (2026-08-06)


### Bug Fixes

* **framework-ui:** trava botões durante a ação (feedback de "executando") + anti-spam ([3284ffc](https://github.com/jhonyralph/jarvis/commit/3284ffc6d59c04b5e9fee6486eff39b63699308e))

# [0.14.0](https://github.com/jhonyralph/jarvis/compare/v0.13.2...v0.14.0) (2026-08-06)


### Features

* **framework:** import por PREVIEW (seed/nativo) com diff e exclusão por arquivo + painel de info da sessão ([ce56bc7](https://github.com/jhonyralph/jarvis/commit/ce56bc708c2c767ee21d758b60957863b9b81fac)), closes [#treeBody](https://github.com/jhonyralph/jarvis/issues/treeBody)

## [0.13.2](https://github.com/jhonyralph/jarvis/compare/v0.13.1...v0.13.2) (2026-08-05)


### Bug Fixes

* **update:** update:verify roda só typecheck (não a suíte e2e flaky) ([efc2ed0](https://github.com/jhonyralph/jarvis/commit/efc2ed0e049444e4402c6b44d0d60fce86066ec9))

## [0.13.1](https://github.com/jhonyralph/jarvis/compare/v0.13.0...v0.13.1) (2026-08-05)


### Bug Fixes

* **desktop:** bandeja mostra o emblema do Jarvis + ponto de status, não um círculo ([805dd8b](https://github.com/jhonyralph/jarvis/commit/805dd8b3e1d6072fcb74f39a40aa478213010d33))

# [0.13.0](https://github.com/jhonyralph/jarvis/compare/v0.12.0...v0.13.0) (2026-08-05)


### Features

* **install:** auto-login (Windows) + linger (Linux) p/ subir após reboot sem login ([976008e](https://github.com/jhonyralph/jarvis/commit/976008ecca22408cc4c12c411128423c5abb2621))

# [0.12.0](https://github.com/jhonyralph/jarvis/compare/v0.11.0...v0.12.0) (2026-08-05)


### Features

* **desktop:** bandeja gerencia o Runner em macOS/Linux, não só Windows ([e9da3b9](https://github.com/jhonyralph/jarvis/commit/e9da3b94a580477475364890675d0848274d2fc3))

# [0.11.0](https://github.com/jhonyralph/jarvis/compare/v0.10.1...v0.11.0) (2026-08-05)


### Bug Fixes

* **bg-jobs:** orienta comandos cmd.exe-safe no jarvis-run ([0bca3dd](https://github.com/jhonyralph/jarvis/commit/0bca3ddcf758edd962d520ef89c4b4fc5ccc761e))


### Features

* **hub-ui:** linha única, menu ⋯ e grupos colapsáveis no Histórico ([3f9e234](https://github.com/jhonyralph/jarvis/commit/3f9e234e3aaedb73357a4c3567a7a2fb70be6bcb))
* **hub-ui:** organiza o Histórico por projeto + arquivar sessões ([862df0d](https://github.com/jhonyralph/jarvis/commit/862df0d61ac333834f1605ade0df0a078abbad74))

## [0.10.1](https://github.com/jhonyralph/jarvis/compare/v0.10.0...v0.10.1) (2026-08-05)


### Bug Fixes

* **ci:** escopa o teste mobile ao launcher (não puxa o apply-context-native, quebrado no Windows) ([47f8d0b](https://github.com/jhonyralph/jarvis/commit/47f8d0b066cb6b2e0b26721df6203fe1c3273ebb))

# [0.10.0](https://github.com/jhonyralph/jarvis/compare/v0.9.0...v0.10.0) (2026-08-05)


### Features

* **mobile:** app agnóstico de servidor (URL in-app) + build Android no CI (iOS wired/off) ([525ffa1](https://github.com/jhonyralph/jarvis/commit/525ffa140b1ed172c342ebff16f8defe45553bac))

# [0.9.0](https://github.com/jhonyralph/jarvis/compare/v0.8.0...v0.9.0) (2026-08-05)


### Bug Fixes

* **update:** fetch com --tags no updater (rótulos de versão limpos, sem "vX +N") ([5500973](https://github.com/jhonyralph/jarvis/commit/55009734e6a88bad3aea15b364bb05d380714a73))


### Features

* **desktop:** centro de controle na bandeja (tray) para Hub e Runner ([6f3fb90](https://github.com/jhonyralph/jarvis/commit/6f3fb9025cb9fecb21e2f346e1205b5a284c4338))

# [0.8.0](https://github.com/jhonyralph/jarvis/compare/v0.7.1...v0.8.0) (2026-08-05)


### Features

* **hub-ui:** busca in-panel (Ctrl+F) + seletor de máquina no terminal ([e7142bd](https://github.com/jhonyralph/jarvis/commit/e7142bd1f0a7f739b357f6a294e9306e6cbb66e9))

## [0.7.1](https://github.com/jhonyralph/jarvis/compare/v0.7.0...v0.7.1) (2026-08-05)


### Bug Fixes

* **desktop:** homepage + author para o empacotamento Linux (electron-builder exige) ([8d5c204](https://github.com/jhonyralph/jarvis/commit/8d5c20496a58331ffbfc4c3e4aaf3951440ce0d5))

# [0.7.0](https://github.com/jhonyralph/jarvis/compare/v0.6.1...v0.7.0) (2026-08-05)


### Features

* **background-jobs:** gatilho in-band + auto-continuação ligada ponta a ponta (Fase 3) ([91018a2](https://github.com/jhonyralph/jarvis/commit/91018a2b5be60c4b381f18d7f22fe2aaf7f4094a))
* **background-jobs:** planejador puro da auto-continuação (guards + prompt) ([915a160](https://github.com/jhonyralph/jarvis/commit/915a1608920b75ce3a90ef00e064b49351215996))
* **background-jobs:** spawner destacado + poll no Hub (Fase 2) ([04efdd8](https://github.com/jhonyralph/jarvis/commit/04efdd8f24619fae3fb169c477d54c37a85ff611))
* **background-jobs:** steering do agente para usar jobs duráveis (Fase 5 — feature completa) ([7f2ec6b](https://github.com/jhonyralph/jarvis/commit/7f2ec6b14a30d3b5a1db98bcbb631770b86bf09f))
* **background-jobs:** store durável para jobs de background do Hub (fundação) ([aa80938](https://github.com/jhonyralph/jarvis/commit/aa80938a1df0442196f1ac5482abb2c1d84773f3))
* **background-jobs:** wiring no Hub — reconciliador de auto-continuação (inerte até o spawner) ([02aa20e](https://github.com/jhonyralph/jarvis/commit/02aa20e87b3c634b79ed4587e9e476eef1681f94))

## [0.6.1](https://github.com/jhonyralph/jarvis/compare/v0.6.0...v0.6.1) (2026-08-05)


### Bug Fixes

* **ci:** pre-push hook não roda no CI — destrava o push de release do semantic-release ([b755dda](https://github.com/jhonyralph/jarvis/commit/b755ddaf18657ac6deda74a4f47b2593966a3465))
* **worktree:** canonicaliza short-path 8.3 e case via realpathSync.native no Windows ([c7f539b](https://github.com/jhonyralph/jarvis/commit/c7f539b5ac3dfc46ff2cc2131960f472d29440bf))

# [0.6.0](https://github.com/jhonyralph/jarvis/compare/v0.5.1...v0.6.0) (2026-08-04)


### Bug Fixes

* **agents:** cancela o turno NA HORA no abort em vez de esperar o 'close' ([47c7834](https://github.com/jhonyralph/jarvis/commit/47c783489b34c672176ffd7513c63b519dfbdc6e))
* **core:** tira histórico do sessions.json do flush síncrono — fim dos stalls do event loop ([22e76de](https://github.com/jhonyralph/jarvis/commit/22e76ded5a2d89ef9f62d7df8da1c0fb4c8c3ad7))
* **hub:** notificação de conclusão objetiva, sem id de sessão nem filler ([7b6237b](https://github.com/jhonyralph/jarvis/commit/7b6237bebf149820381b16af04baeb90463e5289))
* **hub:** trava de instância única (mutex) no supervisor start-hub.ps1 ([d81039c](https://github.com/jhonyralph/jarvis/commit/d81039c53bc708b98a0257cb7619d4dcbb32ba26))
* **hub:** watchdog de atualização travada — detecta awaiting_restart offline e alerta o dono ([9850349](https://github.com/jhonyralph/jarvis/commit/985034925ecc0d5fe85d3ca40466bbe01cd3df93))
* **mobile:** auto-detecta JDK 21 no build e libera microfone no WebView ([6cf36cb](https://github.com/jhonyralph/jarvis/commit/6cf36cbb899bcca23990becabcadebabd1beddc3))
* **queue:** remoção por msgId estável + cancelamento honrado no flush ([3cd9034](https://github.com/jhonyralph/jarvis/commit/3cd90341ae757751fb9696ad547ff80dc4b837ed))
* **runner:** corrige recursão infinita do updater (função Git sombreava git.exe) ([7b75ff7](https://github.com/jhonyralph/jarvis/commit/7b75ff7ddf849049843b0874c70a8438691729a6))
* **runner:** corta crédito à toa de turnos órfãos — abort por queda sustentada + reaper de pai-morto ([7650819](https://github.com/jhonyralph/jarvis/commit/76508199a570455070028f7b5804e19ffa81bc20))
* **scripts:** BOM UTF-8 nos launchers .ps1 (parse correto no Windows PowerShell 5.1) ([c72f1aa](https://github.com/jhonyralph/jarvis/commit/c72f1aa4ae2ed052d81b393659b8948b1eaa37bb))
* **scripts:** log dos launchers em UTF-16LE para casar com o `*>>` do node ([fcc6e60](https://github.com/jhonyralph/jarvis/commit/fcc6e601eb4f2b8d0564c869963b2799f03a3e76))
* **ui:** feedback visível no painel de framework + detecção de Hub desatualizado ([9ca33e9](https://github.com/jhonyralph/jarvis/commit/9ca33e94e4b583f95abb9510a9473db58e776ffc))
* **ui:** settings mobile como abas roláveis com busca expansível ([408dabd](https://github.com/jhonyralph/jarvis/commit/408dabd14963ccd4bdb0c517aceae207da1fd27a))
* **worktree:** reconcilia drive-letter minúsculo do git no Windows ([1dbb2b9](https://github.com/jhonyralph/jarvis/commit/1dbb2b9d7c6e0e1b78c7b1bf59b8342b0b2da80a)), closes [#443-451](https://github.com/jhonyralph/jarvis/issues/443-451)


### Features

* **agents:** fallback de IA por limite/crédito com cache de exaustão ([ac2fd69](https://github.com/jhonyralph/jarvis/commit/ac2fd697964c98979854ae6dbbc2540f0ecdb68c))
* **framework:** gestão do framework universal — inventário, scan de segurança, import zip/GitHub e atualização ([2dedbe1](https://github.com/jhonyralph/jarvis/commit/2dedbe18bcf486368477fa3edfdf3f14a9afed0e))
* **framework:** prévia de import com diff e default sobrescrever para fontes já importadas ([7b8ed15](https://github.com/jhonyralph/jarvis/commit/7b8ed151b3f52286718799c34b6511022c086b2d))
* **hub:** observabilidade ampla + updater resiliente (phone-home, retarget, rollback de crash-loop) ([862e9d3](https://github.com/jhonyralph/jarvis/commit/862e9d3753f8641e03163e23a3cc6c61372f7fbc))
* mobile UX, voice/wake, Solution Workspace, automation + assistant integration ([4e8ba9e](https://github.com/jhonyralph/jarvis/commit/4e8ba9e033cf0c05ecd12dd3f3c604bdb2295952))
* **observability:** log estruturado com nível, on/off e retenção + evento de turno (custo/tokens/tempo) ([abf4bb1](https://github.com/jhonyralph/jarvis/commit/abf4bb1c252779b38c01a957b3215658387826a0)), closes [#3](https://github.com/jhonyralph/jarvis/issues/3)
* **observability:** painel de Ajustes do log — ligar/desligar, nível e retenção ([ca204a7](https://github.com/jhonyralph/jarvis/commit/ca204a78768d4110ab76cd17d5322c9d71f7b7ca))
* **observability:** versão legível por máquina (tag + distância) + trava de instância no runner ([d29f70e](https://github.com/jhonyralph/jarvis/commit/d29f70e7a8f4535c4052c3aebc344d3c52e8ed1b))
* **personal-assistant:** PAC-01..25 personal context engine ([c4a4aa9](https://github.com/jhonyralph/jarvis/commit/c4a4aa9c3abca6857316adc8efda621b04752cfe))
* **personal:** descoberta de fontes de eventos por região, sob demanda ([aa92621](https://github.com/jhonyralph/jarvis/commit/aa926213cd3bb33e77b4a98f237fee63c9e02625))
* **personal:** fontes globais gratuitas ligadas e consentidas por padrão ([23ade5d](https://github.com/jhonyralph/jarvis/commit/23ade5d14c8922274a541b49eefcf9bd8c6da70b))
* **ui:** ajuda rica em todas as seções, saves por aba e ajustes mobile ([b90cf77](https://github.com/jhonyralph/jarvis/commit/b90cf77923da7be60a2a9a0ec74d09a3d3ad8223))
* **ui:** editor de arquivos do framework em modal com árvore e guard de não-salvo ([1136ee4](https://github.com/jhonyralph/jarvis/commit/1136ee46d7f7b9d1994c4b8fdebf1fb8414664df))
* **ui:** painel de ajuda rico por seção e rodapé de settings contextual ([22ad8e4](https://github.com/jhonyralph/jarvis/commit/22ad8e42c797a50b75074d6bd746118444c9eecb))
* **voice:** STT na GPU (P1000) + idioma fixo pt + instrumentação de latência ([c3c335e](https://github.com/jhonyralph/jarvis/commit/c3c335e6c85497aedcd56c8274c4169e38f8da14))


### Performance Improvements

* **routing:** timeout no roteamento automático com fallback determinístico + log de duração ([b760e20](https://github.com/jhonyralph/jarvis/commit/b760e20a72225b5256d014424d10768c7b0ec384))
* **voice:** pré-aquece STT/TTS no boot + instrumenta timing de voz e do turno do Claude Code ([8b7e7db](https://github.com/jhonyralph/jarvis/commit/8b7e7db3a672a478164067c847f3d01a4a779a64))

## [0.5.1](https://github.com/jhonyralph/jarvis/compare/v0.5.0...v0.5.1) (2026-07-28)


### Bug Fixes

* **runner:** harden mobile and update recovery ([931eaf8](https://github.com/jhonyralph/jarvis/commit/931eaf84c0c73d297d7f82cfbc8ce608eff4c1ad))

# [0.5.0](https://github.com/jhonyralph/jarvis/compare/v0.4.1...v0.5.0) (2026-07-28)


### Features

* **desktop:** install:desktop ja deixa o atalho pronto no lancador do SO ([6069b16](https://github.com/jhonyralph/jarvis/commit/6069b1608d6daee4cfd3978d2daf2d15d54d1d61))

## [0.4.1](https://github.com/jhonyralph/jarvis/compare/v0.4.0...v0.4.1) (2026-07-28)


### Bug Fixes

* **hub:** responder um card de decisao nao vira mais 'Nao ha aprovacoes pendentes' ([af15019](https://github.com/jhonyralph/jarvis/commit/af150190732925c9f85c54f114de26dcdb6d9b8b))

# [0.4.0](https://github.com/jhonyralph/jarvis/compare/v0.3.1...v0.4.0) (2026-07-28)


### Features

* **desktop:** app encontravel na busca do sistema nos tres SOs ([5266baa](https://github.com/jhonyralph/jarvis/commit/5266baadfee3104ea3067f294fbb0d5f1bc3b43d))

## [0.3.1](https://github.com/jhonyralph/jarvis/compare/v0.3.0...v0.3.1) (2026-07-28)


### Bug Fixes

* **desktop:** valida e normaliza JARVIS_APP_HUB_URL numa regra unica ([7d41b45](https://github.com/jhonyralph/jarvis/commit/7d41b4558af51cfd9480a7ff579d36c4d231f226))

# [0.3.0](https://github.com/jhonyralph/jarvis/compare/v0.2.1...v0.3.0) (2026-07-28)


### Features

* **scripts:** comando unico multiplataforma para os scripts operacionais ([a3d9530](https://github.com/jhonyralph/jarvis/commit/a3d9530cb54fe69fb833533409b9778d1c515424))

## [0.2.1](https://github.com/jhonyralph/jarvis/compare/v0.2.0...v0.2.1) (2026-07-28)


### Bug Fixes

* **ci:** anexa instaladores na release do semantic-release (releaseType: release) ([ac3967e](https://github.com/jhonyralph/jarvis/commit/ac3967e0efddca3d01d14482cdff564bf362e322))

# [0.2.0](https://github.com/jhonyralph/jarvis/compare/v0.1.0...v0.2.0) (2026-07-28)


### Bug Fixes

* **test:** corrige 3 testes que so falhavam no Linux (CI vermelho desde 22/07) ([72f3f2b](https://github.com/jhonyralph/jarvis/commit/72f3f2b163d782f3d2044fcb2afaafcff1a274ff))
* **test:** e2e de update espera o Hub morrer antes de resubir na mesma porta ([c9aa5bd](https://github.com/jhonyralph/jarvis/commit/c9aa5bdc89bcbc4f1965d7f4b5f199035d22957f))


### Features

* **desktop:** atualizacao do app controlada pela UI web (banner + verificar + instalar) ([b85fed7](https://github.com/jhonyralph/jarvis/commit/b85fed74c4b9a86b79507000068d4a55420a061c))

# Changelog

All notable changes to Jarvis. Versions follow the root `package.json`.

Releases are **automatic**: every push to `main` runs `.github/workflows/release.yml`, which reads the
[Conventional Commits](https://www.conventionalcommits.org) since the last tag, decides the next
semver, updates this file and both `package.json`s (root + `desktop/`), tags, publishes the GitHub
Release and builds the desktop installers for it. `feat:` → minor, `fix:`/`perf:` → patch,
`BREAKING CHANGE:` → major; a push with only `docs:`/`chore:`/`style:` cuts no release.
`scripts/release.ps1` stays available for a manual/offline cut.

## [0.1.0] — baseline

The first versioned baseline, after a large production-hardening + product pass. Grouped by theme;
items marked **(device/runtime)** are shipped in code but await the owner's on-device or live testing.

### Reliability
- Remote-runner mid-turn disconnect no longer hangs the client: the Hub ends the turn (synthetic
  `cancelled`), clears stale run state, and reaps half-open sockets via pong liveness.
- Turn resume: a runner buffers turn output during a network blip and replays it on reconnect, so the
  live stream + final reply aren't lost **(device — needs a remote runner to exercise)**.
- Per-session offline banner in the client when the session's machine is down.

### Security & multi-user
- Per-runner authorization is now enforced (was defined but never checked): a member only drives the
  runners in their invite; the owner has all. Machine list + fleet filtered per access.
- Audit log records successful auth and rotates by size (`JARVIS_AUDIT_MAX_MB`).
- Owner passphrase minimum raised 4 → 8.

### Observability & ops
- `GET /health` (`/healthz`) → `{ok,version,uptime,runners}`.
- Fleet dashboard: per-turn latency p50/p95 + error rate per machine, "offline for N min" + a
  prolonged-offline push alert (`JARVIS_OFFLINE_ALERT_MIN`).
- Setup doctor (`scripts/jarvis-doctor.*`) and guided onboarding (`scripts/jarvis-setup.*`).

### Agents & packaging
- Third pluggable agent: **Aider** (`JARVIS_AGENT=aider`), experimental **(needs `aider` + a model key)**.
- Single-source version (`@jarvis/core` VERSION) + release script.
- Sandboxed runner via Docker Compose (`docker-compose.runner.yml`).

### Mobile app (Capacitor shell — foundation + native bridge)
- `mobile/` Capacitor scaffold with an OTA model (loads the live UI from the Hub; native layer via the
  store). Feature-detected client bridge — the browser PWA is untouched.
- Native push (FCM/APNs) alongside web-push, share in/out, biometric app-unlock, and a background
  wake-word plugin contract + wiring. **All (device) — build + test on a real device;** the native
  wake-word detector itself is specced, not written.

### i18n
- pt-BR / en / es for the chrome, voice statuses, high-frequency toasts, and spoken-op statuses. Full
  coverage of the remaining static Settings labels is ongoing.

### Foundations (earlier in the initiative)
- Crash-safe atomic JSON persistence, typecheck + test suite + CI, PWA, turn-lifecycle unification,
  cost guard-rail, cron routines, semantic memory, MCP server, ambient voice, fleet dashboard.
