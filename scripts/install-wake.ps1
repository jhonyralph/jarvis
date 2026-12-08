# Registra (ou corrige) a tarefa agendada "JarvisWake": o listener local do "Jarvis" no Hub.
# Execute este instalador somente na máquina que hospeda o Hub. Runners não têm microfone nem
# listener de wake; Android e desktop cliente usam texto/push-to-talk contra o Hub.
#
# Por que este script existe (analise de 2026-10-07): a tarefa era criada a mao, so com gatilho de
# logon e `powershell -WindowStyle Hidden`. Com o Windows Terminal como terminal padrao, o console da
# tarefa vira uma JANELA visivel; fechar essa janela matou o listener e o supervisor juntos em 30/09
# ("forrtl: error (200): program aborting due to window-CLOSE event"), e nada o religou ate o proximo
# logon. RestartCount da tarefa so cobre falha AO INICIAR, nao processo que morre depois.
#
# O que muda:
#   - conhost.exe --headless: console sem janela, entao nao ha o que fechar;
#   - gatilho de repeticao a cada 5 min + IgnoreNew: se o supervisor morrer, volta em ate 5 min, e
#     enquanto ele vive o gatilho e um no-op;
#   - LogonType Interactive: o microfone e da sessao do usuario (nao roda na sessao 0 de servico).
#
# Roda como o usuario atual, sem admin. Uso:
#   powershell -ExecutionPolicy Bypass -File scripts\install-wake.ps1          # registra e inicia
#   powershell -ExecutionPolicy Bypass -File scripts\install-wake.ps1 -NoStart # so registra
param([switch]$NoStart)
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'start-wake.ps1'
$root = Split-Path $PSScriptRoot -Parent
$listener = Join-Path $root 'services\voice\wake_listener.py'
$win = [Environment]::GetFolderPath('Windows')
$ps = Join-Path $win 'System32\WindowsPowerShell\v1.0\powershell.exe'
$conhost = Join-Path $win 'System32\conhost.exe'
$user = '{0}\{1}' -f [Environment]::UserDomainName, [Environment]::UserName

$hubEnv = Join-Path $env:USERPROFILE '.jarvis\hub.env'
if (Test-Path $hubEnv) {
  Get-Content $hubEnv | ForEach-Object {
    if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*)$') {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim().Trim('"'), 'Process')
    }
  }
}
if (-not (Test-Path $listener)) { throw "wake_listener.py nao encontrado em $listener" }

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
  throw "Python do listener nao encontrado. Rode scripts\\install-voice.ps1 ou configure JARVIS_PYTHON em $hubEnv"
}
$moduleProbe = (& $pythonExe -c 'import numpy, sounddevice, websocket, openwakeword' 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) {
  throw "As dependencias do listener nao estao instaladas no Python '$pythonExe'. Rode scripts\\install-voice.ps1. $moduleProbe"
}
Write-Host "Python do listener: $pythonExe" -ForegroundColor DarkGray

function Set-HubEnvValue([string]$Name, [string]$Value) {
  # No Windows, hub.env tem local fixo em %USERPROFILE%\.jarvis; o launcher da tarefa lê este
  # mesmo caminho independentemente de JARVIS_HOME, que é apenas a raiz do estado do Hub.
  $path = $hubEnv
  $dir = Split-Path -Parent $path
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $lines = if (Test-Path $path) { @(Get-Content -LiteralPath $path) } else { @() }
  $pattern = '^\s*' + [regex]::Escape($Name) + '\s*='
  $found = $false
  $updated = @($lines | ForEach-Object {
    if ($_ -match $pattern) { $found = $true; '{0}="{1}"' -f $Name, $Value } else { $_ }
  })
  if (-not $found) { $updated += ('{0}="{1}"' -f $Name, $Value) }
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllLines($path, [string[]]$updated, $utf8)
  $env:JARVIS_PYTHON = $pythonExe
}
Set-HubEnvValue 'JARVIS_PYTHON' $pythonExe

$action = New-ScheduledTaskAction -Execute $conhost `
  -Argument ('--headless "{0}" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{1}"' -f $ps, $script)
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
$every5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

# A instancia antiga (com janela) precisa sair, senao IgnoreNew mantem ela de pe.
try { Stop-ScheduledTask -TaskName 'JarvisWake' -ErrorAction Stop } catch { <# nao instalada ou parada #> }
$stopDeadline = (Get-Date).AddSeconds(10)
do {
  # Stop-ScheduledTask e assincrono: sem drenar a arvore, Start-ScheduledTask abaixo pode ser um
  # no-op por causa de MultipleInstances=IgnoreNew e o listener so volta no proximo gatilho.
  $oldWake = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $_.CommandLine -and
        (($_.CommandLine -match 'start-wake\.ps1') -or ($_.CommandLine -match 'wake_listener\.py'))
    })
  foreach ($proc in $oldWake) {
    Write-Host "Encerrando listener antigo (pid $($proc.ProcessId))" -ForegroundColor Yellow
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
  if (-not $oldWake) { break }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $stopDeadline)

Register-ScheduledTask -TaskName 'JarvisWake' `
  -Description 'Listener local do "Jarvis" (services/voice/wake_listener.py), sem janela, religado a cada 5 min se cair.' `
  -Action $action -Trigger @($atLogon, $every5) -Settings $settings -Principal $principal -Force | Out-Null
Write-Host 'OK: tarefa "JarvisWake" registrada (logon + verificacao a cada 5 min, sem janela).'

if (-not $NoStart) {
  Start-ScheduledTask -TaskName 'JarvisWake'
  # A primeira importacao de numpy/openwakeword pode demorar mais que a janela de 8s, principalmente
  # depois de um update. Espere alguns ciclos sem transformar um listener apenas lento em falso alerta.
  $deadline = (Get-Date).AddSeconds(30)
  do {
    Start-Sleep -Seconds 2
    $alive = Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -match 'wake_listener\.py' }
    if ($alive) { break }
  } while ((Get-Date) -lt $deadline)
  if ($alive) {
    $wakeLog = Join-Path $env:USERPROFILE '.jarvis\wake.log'
    # O Windows PowerShell pode misturar UTF-8 do launcher com UTF-16LE da saída nativa do Python.
    # Remover NULs mantém o pós-instalação legível e permite identificar registro/erro do ciclo atual.
    $recentLines = if (Test-Path $wakeLog) {
      @(Get-Content -LiteralPath $wakeLog -Tail 100 -ErrorAction SilentlyContinue | ForEach-Object { ([string]$_) -replace "`0", '' })
    } else { @() }
    $lastStart = -1
    for ($i = 0; $i -lt $recentLines.Count; $i++) { if ($recentLines[$i] -match 'iniciando wake listener') { $lastStart = $i } }
    $recent = if ($lastStart -ge 0) { ($recentLines[$lastStart..($recentLines.Count - 1)] -join "`n") } else { ($recentLines -join "`n") }
    if ($recent -match 'listener registrado no Hub|dedicated listener authenticated') {
      Write-Host "Listener registrado no Hub (pid $($alive.ProcessId -join ', '))." -ForegroundColor Green
    } elseif ($recent -match 'microfone: error|microfone nao|listener rejeitado|authentication failed|Hub rejeitou') {
      Write-Host "Processo do listener no ar, mas a escuta ainda tem erro. Veja ~/.jarvis/wake.log e Configuracoes > Voz." -ForegroundColor Yellow
    } else {
      Write-Host "Listener no ar (pid $($alive.ProcessId -join ', ')); ainda aguardando registro/estado do microfone. Veja ~/.jarvis/wake.log" -ForegroundColor Yellow
    }
  }
  else {
    $state = (Get-ScheduledTask -TaskName 'JarvisWake' -ErrorAction SilentlyContinue).State
    if ($state -eq 'Running') {
      Write-Host 'Tarefa JarvisWake iniciada; listener ainda esta carregando. Veja ~/.jarvis/wake.log se nao conectar.' -ForegroundColor Yellow
    } else {
      Write-Host 'Listener ainda nao apareceu - veja ~/.jarvis/wake.log' -ForegroundColor Yellow
    }
  }
}
