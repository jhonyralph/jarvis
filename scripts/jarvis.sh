#!/usr/bin/env sh
# jarvis.sh — host-side recovery/admin (macOS/Linux), mirrors jarvis.ps1. Talks to the
# Hub's loopback admin API (127.0.0.1, never exposed), so it works even with NO device
# logged in. Run it ON the Hub machine.
#
#   ./scripts/jarvis.sh owner              # gera convite de DONO (recuperar acesso)
#   ./scripts/jarvis.sh machine "Meu Mac"  # token p/ adicionar esta/outra máquina como runner
#   ./scripts/jarvis.sh voice-token "Listener da sala" [deviceId]
#   ./scripts/jarvis.sh status | claimcode | audit | passphrase-clear
#   ./scripts/jarvis.sh revoke <deviceId>
BASE="http://127.0.0.1:${JARVIS_ADMIN_PORT:-4578}"
post() { curl -fsS -X POST "$BASE$1" -H 'content-type: application/json' -d "$2" || echo "(hub rodando? $BASE)"; echo; }
get()  { curl -fsS "$BASE$1" || echo "(hub rodando? $BASE)"; echo; }
cmd="${1:-status}"
case "$cmd" in
  owner)            post /admin/invite '{"role":"owner","ttlSec":86400}';;
  invite)           post /admin/invite '{"role":"member","ttlSec":86400}';;
  machine)          post /admin/runner-token "{\"label\":\"${2:-runner}\"}";;
  status)           get  /admin/status;;
  voice)
    shift
    command="${*:-status}"
    post /admin/voice "{\"command\":\"/voice ${command}\"}";;
  voice-token)
    label="${2:-Listener de voz}"
    if [ -n "${3:-}" ]; then
      post /admin/voice-token "{\"label\":\"${label}\",\"deviceId\":\"$3\"}"
    else
      post /admin/voice-token "{\"label\":\"${label}\"}"
    fi;;
  voice-tokens)     get /admin/voice-tokens;;
  voice-token-revoke) post /admin/voice-token/revoke "{\"tokenId\":\"$2\"}";;
  claimcode)        get  /admin/claimcode;;
  audit)            get  "/admin/audit?n=${2:-100}";;
  update)           get  /admin/update;;
  update-apply)     echo "Atualizando o Hub (vai reiniciar)..."; post /admin/update '{}';;
  update-rollback)  echo "Revertendo (vai reiniciar)..."; post /admin/update/rollback '{}';;
  passphrase-clear) post /admin/passphrase '{"clear":true}';;
  revoke)           post /admin/revoke "{\"deviceId\":\"$2\"}";;
  *) echo "uso: jarvis.sh {owner|invite|machine|status|voice [status|use <id>|on|off|failover on|failover off]|voice-token <label> [deviceId]|voice-tokens|voice-token-revoke <tokenId>|claimcode|audit|update|update-apply|update-rollback|passphrase-clear|revoke <id>}";;
esac
