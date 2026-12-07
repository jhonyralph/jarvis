# Registra as tarefas agendadas "JarvisHub" e "JarvisWake" para subir o Hub e a escuta local
# automaticamente no logon.
# Roda como o usuário atual, sem privilégios de admin, sem limite de tempo (é servidor).
$script  = Join-Path $PSScriptRoot 'start-hub.ps1'
$action  = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $script)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
# RestartCount é backstop caso o próprio supervisor (start-hub.ps1) morra — o self-heal
# do node fica no loop do launcher. ExecutionTimeLimit=0 porque é servidor (roda sem fim).
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 30 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew

# Mesma garantia do runner: o serviço tem que ser a única instância. IgnoreNew só cobre a task;
# um `npm start` esquecido num terminal continuaria segurando a porta do Hub.
try { Stop-ScheduledTask -TaskName 'JarvisHub' -ErrorAction Stop } catch { <# nao instalada ainda #> }
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -match 'apps[\\/]hub[\\/]src[\\/]index\.ts' } |
  ForEach-Object {
    Write-Host "Encerrando hub ja em execucao (pid $($_.ProcessId)) — o servico assume a partir de agora." -ForegroundColor Yellow
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }

Register-ScheduledTask -TaskName 'JarvisHub' `
  -Description 'Sobe e supervisiona o Jarvis Hub no logon.' `
  -Action $action -Trigger $trigger -Settings $settings -RunLevel Limited -Force | Out-Null

Write-Host 'OK: tarefa "JarvisHub" registrada (gatilho: logon do usuario).'

# O listener local roda somente no host do Hub e tem uma tarefa separada porque precisa da sessao
# interativa do usuario para acessar o microfone. Antes ele era uma etapa manual, então uma instalação
# nova do Hub podia ficar funcional no texto, mas sempre mostrar a escuta do PC como desconectada.
$wakeInstaller = Join-Path $PSScriptRoot 'install-wake.ps1'
if (Test-Path $wakeInstaller) {
  Write-Host ''
  Write-Host 'Instalando listener local (JarvisWake)...' -ForegroundColor Cyan
  try {
    & $wakeInstaller
    Write-Host 'OK: listener local instalado.' -ForegroundColor Green
  } catch {
    # Voz é opcional para o Hub; não deixe uma falha de driver/dependência de áudio desfazer a
    # instalação do servidor. O caminho de correção fica explícito e o doctor detecta a tarefa.
    Write-Host "AVISO: não consegui instalar o listener local: $($_.Exception.Message)" -ForegroundColor Yellow
    Write-Host '       Rode depois: powershell -ExecutionPolicy Bypass -File scripts\install-wake.ps1' -ForegroundColor DarkGray
  }
} else {
  Write-Host 'AVISO: scripts\install-wake.ps1 não encontrado; JarvisWake não foi instalado.' -ForegroundColor Yellow
}

Write-Host 'Para testar agora sem reiniciar:  Start-ScheduledTask -TaskName JarvisHub'
Write-Host 'Para remover:                      powershell -File scripts\uninstall-autostart.ps1'
