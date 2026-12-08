# Jarvis Wake launcher — tarefa agendada "JarvisWake" (somente no Hub).
#
# Mantém o único listener local de "Jarvis" de pé na máquina do Hub. O wake_listener.py usa o
# microfone do Hub, valida o gatilho em português localmente e abre a conversa Realtime após o wake.
# Runners são headless e não devem instalar esta tarefa; Android e clientes usam voz manual.
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$voice = Join-Path $root 'services\voice'
$log = Join-Path $env:USERPROFILE '.jarvis\wake.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Log($m) { Add-Content -Path $log -Value ("[wake-launcher] {0} {1}" -f (Get-Date -Format o), $m) }

# Instancia unica: a tarefa (scripts/install-wake.ps1) dispara este launcher no logon E a cada 5 min.
# IgnoreNew so impede duplicata DA TAREFA; um start manual em paralelo abriria dois microfones.
# Fail-open: sem mutex, segue (o pior caso e o comportamento antigo).
try {
  $created = $false
  $script:WakeMutex = New-Object System.Threading.Mutex($true, 'JarvisWakeSupervisor', [ref]$created)
  if (-not $created) { Log 'outro supervisor do wake ja ativo (mutex) - este encerra'; return }
} catch { Log "mutex indisponivel ($($_.Exception.Message)) - seguindo" }

$env:PATH = "C:\Program Files\nodejs;$env:USERPROFILE\.local\bin;$env:PATH"

$hubEnv = Join-Path $env:USERPROFILE '.jarvis\hub.env'
if (Test-Path $hubEnv) {
  Get-Content $hubEnv | ForEach-Object {
    if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*)$') {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim().Trim('"'), 'Process')
    }
  }
}

if (-not $env:JARVIS_HUB_WS) { $env:JARVIS_HUB_WS = 'ws://127.0.0.1:4577' }
if (-not $env:JARVIS_WAKE_LANG) { $env:JARVIS_WAKE_LANG = 'pt' }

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

$pythonExe = Resolve-JarvisPython
if (-not $pythonExe) {
  Log ('Python do listener nao encontrado. Configure JARVIS_PYTHON em ' + $hubEnv + ' ou rode scripts\\install-voice.ps1')
  exit 1
}
Log ('python=' + $pythonExe)

Set-Location $voice
while ($true) {
  Log ("iniciando wake listener em " + $env:JARVIS_HUB_WS)
  & $pythonExe "$voice\wake_listener.py" *>> $log
  $exitCode = $LASTEXITCODE
  Log ('wake listener encerrou (codigo ' + $exitCode + ') - reiniciando em 3s')
  Start-Sleep -Seconds 3
}
