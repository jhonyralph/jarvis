<#
  jarvis.ps1 - host-side recovery/admin for Jarvis auth (loopback only).

  Talks to the Hub's admin API on 127.0.0.1 (never exposed to the network), so it
  works even when NO device is logged in - the answer to "how do I generate a code
  if I have no devices?". You must run it ON the host machine.

  Uso:
    .\scripts\jarvis.ps1 owner            # gera convite de DONO (recuperar acesso)
    .\scripts\jarvis.ps1 invite           # gera convite de MEMBRO
    .\scripts\jarvis.ps1 invite -ttl 3600 # convite de membro valido por 1h
    .\scripts\jarvis.ps1 invite -label "Notebook do Joao"   # nomeia o convite (vira o nome do aparelho)
    .\scripts\jarvis.ps1 status           # dispositivos + convites pendentes
    .\scripts\jarvis.ps1 audit            # ultimas acoes (quem fez o que)
    .\scripts\jarvis.ps1 voice-token -label "Desktop da sala" # credencial dedicada para listener remoto
    .\scripts\jarvis.ps1 voice-token-revoke -deviceId <tokenId>
    .\scripts\jarvis.ps1 claimcode        # mostra o codigo de claim (se ainda sem dono)
    .\scripts\jarvis.ps1 revoke -deviceId <id>
    .\scripts\jarvis.ps1 revoke-all       # revoga TODOS os dispositivos (reset)
#>
param(
  [Parameter(Position = 0)][string]$cmd = 'status',
  [int]$ttl = 86400,
  [string]$deviceId = '',
  [string]$label = '',
  [string]$pass = '',
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$rest = @()
)
$port = if ($env:JARVIS_ADMIN_PORT) { $env:JARVIS_ADMIN_PORT } else { 4578 }
$base = "http://127.0.0.1:$port"

function Show-Invite($r) {
  Write-Host ''
  Write-Host '  Codigo do convite:' -ForegroundColor Cyan
  Write-Host "    $($r.code)" -ForegroundColor White
  if ($r.link) {
    Write-Host '  Link (abra no dispositivo novo):' -ForegroundColor Cyan
    Write-Host "    $($r.link)" -ForegroundColor White
  }
  Write-Host ''
  Write-Host '  No app: recarregue e cole o codigo na tela de pareamento.' -ForegroundColor DarkGray
}

try {
  switch ($cmd) {
    'owner'      { Show-Invite (Invoke-RestMethod -Method Post "$base/admin/invite" -Body (@{ role = 'owner'; ttlSec = $ttl; label = $label } | ConvertTo-Json) -ContentType 'application/json') }
    'invite'     { Show-Invite (Invoke-RestMethod -Method Post "$base/admin/invite" -Body (@{ role = 'member'; ttlSec = $ttl; label = $label } | ConvertTo-Json) -ContentType 'application/json') }
    'machine'    {
      $lbl = if ($label) { $label } else { 'runner' }
      $r = Invoke-RestMethod -Method Post "$base/admin/runner-token" -Body (@{ label = $lbl } | ConvertTo-Json) -ContentType 'application/json'
      Write-Host ''
      Write-Host '  Token da maquina:' -ForegroundColor Cyan
      Write-Host "    $($r.token)" -ForegroundColor White
      Write-Host '  Hub:' -ForegroundColor Cyan
      Write-Host "    $($r.hub)" -ForegroundColor White
      Write-Host ''
      Write-Host '  Na maquina nova (com o repo jarvis clonado), instale como servico:' -ForegroundColor DarkGray
      Write-Host "    Windows:   .\scripts\install-runner.ps1 -Hub '$($r.hub)' -Token '$($r.token)' -Label '$lbl'" -ForegroundColor White
      Write-Host "    Mac/Linux: ./scripts/install-runner.sh -h '$($r.hub)' -t '$($r.token)' -l '$lbl'" -ForegroundColor White
      Write-Host '  (autostart via Task Scheduler / launchd / systemd; a maquina aparece no seletor do Hub)' -ForegroundColor DarkGray
    }
    'status'     { Invoke-RestMethod "$base/admin/status" | ConvertTo-Json -Depth 6 }
    'voice'      {
      $voiceArgs = if ($rest.Count) { $rest -join ' ' } else { 'status' }
      Invoke-RestMethod -Method Post "$base/admin/voice" -Body (@{ command = "/voice $voiceArgs" } | ConvertTo-Json) -ContentType 'application/json' | ConvertTo-Json -Depth 8
    }
    'voice-token' {
      $lbl = if ($label) { $label } else { 'Listener de voz' }
      $body = @{ label = $lbl }
      if ($deviceId) { $body.deviceId = $deviceId }
      $r = Invoke-RestMethod -Method Post "$base/admin/voice-token" -Body ($body | ConvertTo-Json) -ContentType 'application/json'
      Write-Host ''
      Write-Host '  Token dedicado do listener (copie agora; ele nao sera exibido novamente):' -ForegroundColor Cyan
      Write-Host "    $($r.token)" -ForegroundColor White
      Write-Host "  Device ID: $($r.deviceId)" -ForegroundColor Cyan
      Write-Host ''
      Write-Host '  No computador listener, configure:' -ForegroundColor DarkGray
      Write-Host "    JARVIS_VOICE_TOKEN=$($r.token)" -ForegroundColor White
      Write-Host "    JARVIS_VOICE_DEVICE_ID=$($r.deviceId)" -ForegroundColor White
    }
    'voice-token-revoke' {
      if (-not $deviceId) { Write-Host 'Informe -deviceId <tokenId> (veja em voice-tokens).' -ForegroundColor Yellow }
      else { Invoke-RestMethod -Method Post "$base/admin/voice-token/revoke" -Body (@{ tokenId = $deviceId } | ConvertTo-Json) -ContentType 'application/json' | ConvertTo-Json }
    }
    'voice-tokens' { Invoke-RestMethod "$base/admin/voice-tokens" | ConvertTo-Json -Depth 8 }
    'audit'      { $n = if ($ttl -eq 86400) { 100 } else { $ttl }; (Invoke-RestMethod "$base/admin/audit?n=$n").audit | ForEach-Object { $t = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$_.ts).LocalDateTime.ToString('MM-dd HH:mm'); "{0}  {1,-14} {2}" -f $t, $_.event, $_.detail } }
    'update'           { Invoke-RestMethod "$base/admin/update" | ConvertTo-Json -Depth 5 }
    'update-apply'     { Write-Host 'Atualizando o Hub (vai reiniciar)...' -ForegroundColor Cyan; Invoke-RestMethod -Method Post "$base/admin/update" | ConvertTo-Json -Depth 5 }
    'update-rollback'  { Write-Host 'Revertendo para a versao anterior (vai reiniciar)...' -ForegroundColor Yellow; Invoke-RestMethod -Method Post "$base/admin/update/rollback" | ConvertTo-Json -Depth 5 }
    'passphrase-clear' { Invoke-RestMethod -Method Post "$base/admin/passphrase" -Body (@{ clear = $true } | ConvertTo-Json) -ContentType 'application/json' | ConvertTo-Json; Write-Host 'Senha do dono removida.' }
    'passphrase-set'   { if (-not $pass) { Write-Host 'Informe -pass "<senha>".' -ForegroundColor Yellow } else { Invoke-RestMethod -Method Post "$base/admin/passphrase" -Body (@{ new = $pass } | ConvertTo-Json) -ContentType 'application/json' | ConvertTo-Json; Write-Host 'Senha do dono definida.' } }
    'claimcode'  { $r = Invoke-RestMethod "$base/admin/claimcode"; if ($r.claimed) { Write-Host 'Ja reivindicado. Use "owner" para gerar um convite de dono.' } else { Write-Host "Claim code: $($r.code)" -ForegroundColor Cyan } }
    'revoke'     { if (-not $deviceId) { Write-Host 'Informe -deviceId <id> (veja em status).' -ForegroundColor Yellow } else { Invoke-RestMethod -Method Post "$base/admin/revoke" -Body (@{ deviceId = $deviceId } | ConvertTo-Json) -ContentType 'application/json' | ConvertTo-Json } }
    'revoke-all' { Invoke-RestMethod -Method Post "$base/admin/revoke-all" | ConvertTo-Json }
    default      { Write-Host "Comando desconhecido: $cmd. Use owner|invite|status|voice|voice-token|voice-tokens|claimcode|revoke|revoke-all." -ForegroundColor Yellow }
  }
} catch {
  Write-Host "Falha ao falar com o Hub em $base - o Jarvis esta rodando?" -ForegroundColor Red
  Write-Host "  ($($_.Exception.Message))" -ForegroundColor DarkGray
}
