<#
  jarvis-doctor.ps1 — pre-flight / health check for a Jarvis machine (Windows).

  Answers "is this box set up correctly?" WITHOUT changing anything: checks the runtime, the agent
  CLI, ports, config, the Hub's /health, autostart, Tailscale, and (optional) the voice deps, then
  prints PASS/WARN/FAIL with a concrete fix for each miss. Read-only; safe to run any time.

  Uso:
    powershell -ExecutionPolicy Bypass -File scripts\jarvis-doctor.ps1
    powershell -ExecutionPolicy Bypass -File scripts\jarvis-doctor.ps1 -Role runner   # runner-box checks

  Exit code: 0 if nothing FAILED (warnings allowed), 1 if any hard check FAILED.
#>
param([ValidateSet('hub', 'runner')][string]$Role = 'hub')

$repo = Split-Path $PSScriptRoot -Parent
$jhome = if ($env:JARVIS_HOME) { $env:JARVIS_HOME } else { $env:USERPROFILE }
$jdir = Join-Path $jhome '.jarvis'
$port = if ($env:JARVIS_PORT) { [int]$env:JARVIS_PORT } else { 4577 }
$adminPort = if ($env:JARVIS_ADMIN_PORT) { [int]$env:JARVIS_ADMIN_PORT } else { 4578 }

# Tarefas agendadas não herdam o PATH do terminal. Leia o mesmo hub.env usado pelo launcher para que
# o doctor teste o Python real da instalação, não um `python` diferente que por acaso esteja no PATH.
$hubEnv = Join-Path $env:USERPROFILE '.jarvis\hub.env'
if (Test-Path $hubEnv) {
  Get-Content $hubEnv | ForEach-Object {
    if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*)$') {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim().Trim('"'), 'Process')
    }
  }
}
function Resolve-JarvisPython {
  $configured = [string]$env:JARVIS_PYTHON
  $candidates = @()
  if ($configured) { $candidates += $configured }
  else { $candidates += @('python.exe', 'python3.exe', 'py.exe') }
  foreach ($candidate in $candidates) {
    try {
      $command = Get-Command $candidate -CommandType Application -ErrorAction Stop | Select-Object -First 1
      if ($command -and $command.Path) { return $command.Path }
    } catch { }
  }
  return $null
}

$script:ok = 0; $script:warn = 0; $script:fail = 0
function Pass($m) { Write-Host "  [OK]   $m" -ForegroundColor Green; $script:ok++ }
function Warn($m, $fix) { Write-Host "  [WARN] $m" -ForegroundColor Yellow; if ($fix) { Write-Host "         → $fix" -ForegroundColor DarkGray }; $script:warn++ }
function Fail($m, $fix) { Write-Host "  [FAIL] $m" -ForegroundColor Red; if ($fix) { Write-Host "         → $fix" -ForegroundColor DarkGray }; $script:fail++ }
function Have($name) { return [bool](Get-Command $name -ErrorAction SilentlyContinue) }

Write-Host ''
Write-Host "Jarvis — diagnóstico de ambiente ($Role)" -ForegroundColor Cyan
Write-Host "  repo=$repo  home=$jdir  port=$port" -ForegroundColor DarkGray
Write-Host ''

# 1) Node >= 22
try {
  $nv = (& node -v) 2>$null
  if (-not $nv) { Fail 'Node.js não encontrado no PATH.' 'Instale Node >= 22 (nodejs.org) e reabra o terminal.' }
  else {
    $major = [int]($nv.TrimStart('v').Split('.')[0])
    if ($major -ge 22) { Pass "Node $nv" }
    else { Fail "Node $nv é antigo (precisa >= 22)." 'Atualize o Node para 22+ (o hub/runner roda via tsx e exige 22).' }
  }
} catch { Fail 'Node.js não encontrado no PATH.' 'Instale Node >= 22 (nodejs.org).' }

# 2) CLIs de agentes: presença + versão sem gastar turno. O suporte real continua explícito:
# complete = referência verificada; unverified = parser implementado, falta probe autenticado;
# limited = sem stream estruturado suficiente para paridade.
$anyAgent = $false
$agents = @(
  @{ Cmd='claude'; Id='claude-code'; Tier='complete' }, @{ Cmd='codex'; Id='codex'; Tier='limited' },
  @{ Cmd='gemini'; Id='gemini'; Tier='unverified' }, @{ Cmd='cursor-agent'; Id='cursor'; Tier='unverified' },
  @{ Cmd='copilot'; Id='copilot'; Tier='unverified' }, @{ Cmd='opencode'; Id='opencode'; Tier='unverified' },
  @{ Cmd='cline'; Id='cline'; Tier='unverified' }, @{ Cmd='qwen'; Id='qwen'; Tier='unverified' },
  @{ Cmd='cn'; Id='continue'; Tier='limited' }, @{ Cmd='kiro-cli'; Id='kiro'; Tier='limited' },
  @{ Cmd='agy'; Id='antigravity'; Tier='limited' }, @{ Cmd='aider'; Id='aider'; Tier='limited' }
)
foreach ($a in $agents) { $cmd = $a.Cmd; if (Have $cmd) { $v = (& $cmd --version 2>&1 | Select-Object -First 1); Pass "Agent '$($a.Id)' [$($a.Tier)] — $cmd $v"; $anyAgent = $true } }
if (-not $anyAgent) { Fail 'Nenhuma CLI de agente suportada no PATH.' 'Instale e autentique ao menos uma; veja docs/agent-parity-matrix.md.' }
else { Warn 'Presença/versão não prova autenticação nem paridade.' 'Rode npm run agents:report e um probe real antes de promover unverified/limited.' }
$perm = if ($env:JARVIS_AGENT_PERMISSION_MODE) { $env:JARVIS_AGENT_PERMISSION_MODE } else { 'full-access (padrão)' }
if ($perm -match '^provider[-_]default$') { Pass "Política de ferramentas: provider-default" } else { Warn "Política de ferramentas: $perm — os agentes podem executar código com acesso total." 'Para usar aprovações/sandbox do provedor: JARVIS_AGENT_PERMISSION_MODE=provider-default.' }

# 3) Repo é um checkout do Jarvis + dependências instaladas
if (Test-Path (Join-Path $repo 'package.json')) {
  Pass 'package.json do repo encontrado'
  if (Test-Path (Join-Path $repo 'node_modules\tsx')) { Pass 'node_modules presentes (tsx instalado)' }
  else { Fail 'node_modules ausentes (tsx não instalado).' "Rode 'npm install' na raiz do repo." }
} else { Fail "Não parece um checkout do Jarvis ($repo)." 'Rode o doctor a partir do repositório clonado.' }

# 4) Portas
$hubListen = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
if ($Role -eq 'hub') {
  if ($hubListen) { Pass "Porta $port com o Hub escutando (pid $($hubListen.OwningProcess | Select-Object -First 1))" }
  else { Warn "Nada escutando na $port." "Suba o Hub (scripts\start-hub.ps1 via tarefa 'JarvisHub') — ou ainda não iniciou." }
  $adminListen = Get-NetTCPConnection -LocalPort $adminPort -State Listen -ErrorAction SilentlyContinue
  if ($adminListen) {
    $loopback = ($adminListen.LocalAddress -eq '127.0.0.1' -or $adminListen.LocalAddress -eq '::1')
    if ($loopback) { Pass "Admin API $adminPort restrita a loopback" }
    else { Fail "Admin API $adminPort NÃO está em loopback ($($adminListen.LocalAddress))." 'A admin API deve ser 127.0.0.1 — verifique o binding.' }
  }
}

# 5) Config em ~/.jarvis
if (Test-Path $jdir) {
  Pass "Diretório de estado $jdir"
  if (Test-Path (Join-Path $jdir 'auth.json')) {
    try { $auth = Get-Content (Join-Path $jdir 'auth.json') -Raw | ConvertFrom-Json; if ($auth.claimed) { Pass 'Auth já reivindicada (tem dono)' } else { Warn 'Auth ainda sem dono (unclaimed).' "Abra o app e pareie com o claim code (.\scripts\jarvis.ps1 claimcode)." } } catch { Warn 'auth.json ilegível.' }
  } elseif ($Role -eq 'hub') { Warn 'auth.json ausente (Hub ainda não subiu uma vez).' 'Inicie o Hub uma vez para gerar auth + claim code.' }
  if ($Role -eq 'runner') {
    if (Test-Path (Join-Path $jdir 'runner.env')) { Pass 'runner.env presente' } else { Fail 'runner.env ausente.' 'Rode scripts\install-runner.ps1 com -Hub e -Token.' }
    if ($env:JARVIS_TOKEN) { Pass 'JARVIS_TOKEN definido no ambiente' } else { Warn 'JARVIS_TOKEN não está no ambiente atual.' 'Normal se vier do runner.env no serviço; sem ele o Hub rejeita o registro.' }
  }
} else { Warn "Sem $jdir ainda." 'É criado no primeiro start do Hub/runner.' }

# 6) Hub /health (código novo — confirma que o servidor no ar tem as features atuais)
if ($Role -eq 'hub' -and $hubListen) {
  try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 5
    if ($h.ok) { Pass "/health OK — uptime $([int]$h.uptime)s, runners $($h.runners)" }
    else { Warn '/health respondeu sem ok=true.' }
  } catch { Warn "/health não respondeu (404 = Hub rodando código antigo, sem essa rota)." 'Reinicie o Hub (scripts\restart-hub.ps1 -Wait) para carregar o código atual.' }
}

# 7) Tailscale (transporte assumido, mas opcional/operador)
if (Have 'tailscale') {
  try { $ts = (& tailscale status 2>$null); if ($ts) { Pass 'Tailscale ativo' } else { Warn 'Tailscale instalado mas sem status.' "Rode 'tailscale up'." } } catch { Warn 'Tailscale presente mas não respondeu.' }
} else { Warn 'Tailscale não encontrado.' 'Recomendado para acesso remoto seguro (a rede assumida). LAN/local funciona sem.' }

# 8) Autostart (tarefa agendada)
$taskName = if ($Role -eq 'hub') { 'JarvisHub' } else { 'JarvisRunner' }
try {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($task) { if ($task.State -eq 'Running') { Pass "Tarefa '$taskName' registrada e rodando" } else { Warn "Tarefa '$taskName' registrada mas '$($task.State)'." "Start-ScheduledTask $taskName" } }
  else { Warn "Tarefa de autostart '$taskName' não registrada." 'Rode scripts\install-autostart.ps1 (hub) ou install-runner.ps1 (runner).' }
} catch { Warn "Não consegui checar a tarefa '$taskName'." }

# O Hub e o listener ocupam tarefas/processos diferentes: o primeiro pode estar saudável enquanto a
# escuta nunca foi instalada. Diagnosticar isso aqui evita depender apenas do aviso da UI.
if ($Role -eq 'hub') {
  try {
    $wakeTask = Get-ScheduledTask -TaskName 'JarvisWake' -ErrorAction SilentlyContinue
    if (-not $wakeTask) {
      Warn 'Tarefa de autostart JarvisWake não registrada.' 'Rode scripts\install-wake.ps1 (o instalador do Hub já faz isso automaticamente).'
    } elseif ($wakeTask.State -eq 'Disabled') {
      Warn "Tarefa 'JarvisWake' está desabilitada." 'Rode scripts\install-wake.ps1 para reativar e iniciar o listener.'
    } else {
      $wakeScript = Join-Path $repo 'scripts\start-wake.ps1'
      $actionText = ($wakeTask.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join ' '
      if ($actionText -notmatch 'conhost\.exe' -or $actionText -notmatch [regex]::Escape($wakeScript)) {
        Warn "Tarefa 'JarvisWake' aponta para uma instalação antiga." 'Rode scripts\install-wake.ps1 para corrigir a ação da tarefa.'
      }
      $wakeProc = @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'wake_listener\.py' })
      $wakeLog = Join-Path $jdir 'wake.log'
      # Windows PowerShell 5.1 grava a saída de comandos nativos redirecionada como UTF-16LE,
      # enquanto o launcher escreve as próprias linhas em UTF-8. O log histórico pode, portanto,
      # conter NULs entre cada caractere; normalize antes de procurar estados de saúde.
      $recentLines = if (Test-Path $wakeLog) {
        @(Get-Content -LiteralPath $wakeLog -Tail 120 -ErrorAction SilentlyContinue | ForEach-Object { ([string]$_) -replace "`0", '' })
      } else { @() }
      $lastStartIndex = -1
      for ($i = 0; $i -lt $recentLines.Count; $i++) { if ($recentLines[$i] -match 'iniciando wake listener') { $lastStartIndex = $i } }
      $sessionLines = if ($lastStartIndex -ge 0) { @($recentLines[$lastStartIndex..($recentLines.Count - 1)]) } else { @($recentLines) }
      $lastMic = @($sessionLines | Where-Object { $_ -match 'microfone:\s+(ok|error|silent)' } | Select-Object -Last 1)
      $lastRegistration = @($sessionLines | Where-Object { $_ -match 'listener registrado no Hub|dedicated listener authenticated' } | Select-Object -Last 1)
      $lastRejection = @($sessionLines | Where-Object { $_ -match 'listener rejeitado|Hub rejeitou|authentication failed|unauth' } | Select-Object -Last 1)
      $lastRegistrationIndex = -1; $lastRejectionIndex = -1
      for ($i = 0; $i -lt $sessionLines.Count; $i++) {
        if ($sessionLines[$i] -match 'listener registrado no Hub|dedicated listener authenticated') { $lastRegistrationIndex = $i }
        if ($sessionLines[$i] -match 'listener rejeitado|Hub rejeitou|authentication failed|unauth') { $lastRejectionIndex = $i }
      }
      if ($wakeProc.Count -eq 0) {
        $info = Get-ScheduledTaskInfo -TaskName 'JarvisWake' -ErrorAction SilentlyContinue
        $result = if ($info) { ' (ultimo resultado 0x{0:X8})' -f ([uint32]$info.LastTaskResult) } else { '' }
        Warn "Tarefa 'JarvisWake' registrada, mas o processo do listener não está em execução$result." 'Rode scripts\install-wake.ps1 e veja ~/.jarvis/wake.log.'
      } elseif ($lastMic -match 'error|silent') {
        Warn "Listener em execução, mas o microfone está em estado de erro/silêncio: $lastMic" 'Selecione um microfone válido em Configurações > Voz ou ajuste JARVIS_WAKE_DEVICE no hub.env.'
      } elseif ($lastRejection -and $lastRejectionIndex -gt $lastRegistrationIndex) {
        Warn "Listener em execução, mas o Hub rejeitou o registro: $lastRejection" 'Confira o wake-token/token do listener e rode scripts\install-wake.ps1 no host do Hub.'
      } elseif ($lastRegistration) {
        Pass "Tarefa 'JarvisWake' registrada, listener conectado ao Hub e processo em execução"
      } else {
        Warn "Processo do listener em execução, mas ainda não há confirmação de registro/microfone no log." 'Aguarde alguns segundos e rode o doctor novamente; veja ~/.jarvis/wake.log.'
      }
    }
  } catch { Warn 'Não consegui checar o listener JarvisWake.' 'Rode scripts\install-wake.ps1 manualmente.' }
}

# 9) Voz (opcional; só no Hub)
if ($Role -eq 'hub') {
  $py = Resolve-JarvisPython
  if ($py) {
    $mods = & $py -c "import importlib.util as u; print(','.join(m for m in ['piper','faster_whisper','openwakeword','sounddevice','websocket'] if u.find_spec(m)))" 2>$null
    $listenerMods = & $py -c "import numpy, sounddevice, websocket, openwakeword" 2>$null
    if ($LASTEXITCODE -eq 0) { Pass "Voz: Python do listener + módulos [$mods]" }
    elseif ($mods) { Warn "Voz: Python presente, mas faltam dependências do listener (numpy/sounddevice/websocket/openwakeword). Módulos encontrados: [$mods]." 'Rode scripts\install-voice.ps1 e depois scripts\install-wake.ps1.' }
    else { Warn 'Voz: Python presente, mas piper/faster_whisper/openwakeword ausentes.' 'Opcional — para voz: npm run install:voice' }
  } else { Warn 'Voz: Python não encontrado.' 'Opcional — o Hub roda em modo texto sem voz; para instalar o listener, rode scripts\install-voice.ps1.' }
}

Write-Host ''
Write-Host "Resumo: $script:ok OK · $script:warn avisos · $script:fail falhas" -ForegroundColor Cyan
if ($script:fail -gt 0) { Write-Host 'Há falhas que bloqueiam o funcionamento — veja os → acima.' -ForegroundColor Red; exit 1 }
elseif ($script:warn -gt 0) { Write-Host 'Funciona, com ressalvas (avisos acima).' -ForegroundColor Yellow; exit 0 }
else { Write-Host 'Tudo certo.' -ForegroundColor Green; exit 0 }
