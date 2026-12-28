# NORTHSTAR — Phase 4D.4 Isolated Local Stack Supervisor
#
# Starts all 6 local services inside ONE supervised process tree (run with IsDaemon: true):
#   1. PostgreSQL 18.7      (:5433)
#   2. Spring Boot backend  (:8080, voice-lab enabled, pstn-pilot disabled, SANDBOX / DRY_RUN)
#   3. Node Voice Gateway   (:3104, VOICE_LAB_ENABLED=true, DRY_RUN, Phase 4D.4 campaign ledger)
#   4. Local LiveKit SFU    (:7880, loopback 127.0.0.1)
#   5. LiveKit Voice Worker (:8081, SARVAM_ONLY, LIVE_PROVIDER_WEBRTC — zero autonomous inference)
#   6. React/Vite Frontend  (:5173)
#
# Security & Financial Guarantees:
# - Reads authorized credentials read-only from primary checkout via Resolve-AuthorizedEnvFile.
# - Never prints secrets, tokens, or API keys.
# - Never reads voice-pilot.env or openai-hybrid.env.
# - Locks OpenAI disabled, PSTN telephony disabled, and campaign ledger to:
#     campaignId = phase4d4-human-acceptance-v1
#     maxAttempts = 5, cumulativeLimit = INR 20.00, maxReservation = INR 4.00, GST = 18%
#     maxDuration = 90s, maxStt = 75s, maxTtsChars = 1200, maxConcurrent = 1, retries = 0

param(
    [switch]$StayRunning = $true
)

$ErrorActionPreference = 'Stop'
$root = 'C:\Projects\Northstar-v2-R2'
$voiceDir = Join-Path $root 'voice-service'
$phase0Dir = Join-Path $root 'server\target\phase0'
$lkDir = Join-Path $phase0Dir 'livekit'
$lkExe = Join-Path $lkDir 'livekit-server.exe'
$lkCfg = Join-Path $lkDir 'livekit-local.yaml'
$pgBin = 'C:\Program Files\PostgreSQL\18\bin'
$pgData = Join-Path $root '.pgdata-r2'
$logDir = Join-Path $env:LOCALAPPDATA 'Northstar\phase4d4-logs'
$campaignDir = Join-Path $voiceDir '.data\campaigns'
$campaignLedger = Join-Path $campaignDir 'phase4d4-human-acceptance.sqlite'
$workerLockFile = Join-Path $voiceDir '.data\livekit-worker-4d4.pid'

New-Item -ItemType Directory -Force -Path $logDir, $campaignDir, $lkDir | Out-Null

function Resolve-AuthorizedEnvFile([string]$explicitEnvVar, [string]$relativePath) {
    $explicit = [Environment]::GetEnvironmentVariable($explicitEnvVar)
    if ($explicit -and (Test-Path -LiteralPath $explicit)) { return $explicit }
    $localPath = Join-Path $root $relativePath
    if (Test-Path -LiteralPath $localPath) { return $localPath }
    try {
        $commonDir = (& git -C $root rev-parse --git-common-dir 2>$null | Select-Object -First 1)
        if ($commonDir) {
            $resolvedCommon = if ([System.IO.Path]::IsPathRooted($commonDir)) { $commonDir } else { Join-Path $root $commonDir }
            $primaryRoot = Split-Path -Parent (Resolve-Path -LiteralPath $resolvedCommon).Path
            $candidate = Join-Path $primaryRoot $relativePath
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
    } catch {}
    return $localPath
}

function Read-SafeEnvMap([string]$filePath) {
    $map = @{}
    if (-not (Test-Path -LiteralPath $filePath)) { return $map }
    Get-Content -LiteralPath $filePath | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith('#') -and $line -match '^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $map[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
        }
    }
    return $map
}

function New-RandomHexSecret([int]$bytes = 24) {
    $buf = New-Object byte[] $bytes
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
    return 'ns4d4_' + ([System.BitConverter]::ToString($buf).Replace('-', '').ToLowerInvariant())
}

function Wait-Http([string]$url, [int]$maxSec) {
    for ($i = 0; $i -lt ($maxSec * 2); $i++) {
        try {
            $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { return $true }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    return $false
}

function Test-PortListening([int]$port) {
    return [bool](Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

$serverEnvMap = Read-SafeEnvMap (Resolve-AuthorizedEnvFile 'NORTHSTAR_SERVER_ENV_PATH' 'server/.env')
$labEnvMap = Read-SafeEnvMap (Resolve-AuthorizedEnvFile 'NORTHSTAR_VOICE_LAB_ENV_PATH' 'server/target/phase0/voice-lab.env')
$voiceEnvMap = Read-SafeEnvMap (Resolve-AuthorizedEnvFile 'NORTHSTAR_VOICE_ENV_PATH' 'voice-service/.env')

$whSecret = if ($serverEnvMap['CALLING_WEBHOOK_SECRET']) { $serverEnvMap['CALLING_WEBHOOK_SECRET'] } elseif ($labEnvMap['CALLING_WEBHOOK_SECRET']) { $labEnvMap['CALLING_WEBHOOK_SECRET'] } else { New-RandomHexSecret 24 }
$evSecret = if ($labEnvMap['CALLING_EVIDENCE_SECRET'] -and $labEnvMap['CALLING_EVIDENCE_SECRET'] -ne $whSecret) { $labEnvMap['CALLING_EVIDENCE_SECRET'] } else { New-RandomHexSecret 24 }
$jwtSecret = if ($serverEnvMap['JWT_SECRET'] -and $serverEnvMap['JWT_SECRET'].Length -ge 32) { $serverEnvMap['JWT_SECRET'] } else { New-RandomHexSecret 24 }
$lkKey = if ($labEnvMap['LIVEKIT_API_KEY']) { $labEnvMap['LIVEKIT_API_KEY'] } else { 'APInorthstarlocal' }
$lkSecret = if ($labEnvMap['LIVEKIT_API_SECRET'] -and $labEnvMap['LIVEKIT_API_SECRET'].Length -ge 24) { $labEnvMap['LIVEKIT_API_SECRET'] } else { New-RandomHexSecret 24 }
$sarvamKey = $voiceEnvMap['SARVAM_API_KEY']

if (-not $sarvamKey -or $sarvamKey.Length -lt 8) {
    throw 'MISSING_SARVAM_API_KEY: Could not resolve SARVAM_API_KEY via authorized env references.'
}
if (-not (Test-Path -LiteralPath $lkExe)) {
    throw "livekit-server.exe missing at $lkExe"
}

# Write local loopback LiveKit config (never touches cloud!)
@"
port: 7880
bind_addresses:
  - 127.0.0.1
rtc:
  node_ip: 127.0.0.1
  tcp_port: 7881
  port_range_start: 52000
  port_range_end: 52100
  use_external_ip: false
keys:
  ${lkKey}: ${lkSecret}
logging:
  level: warn
"@ | Set-Content -LiteralPath $lkCfg -Encoding UTF8

# Set shared locked Phase 4D.4 environment for child processes (Gateway + Worker)
$env:VOICE_ENV_PROFILE = 'LOCAL_VOICE_LAB'
$env:VOICE_LAB_ENABLED = 'true'
$env:VOICE_RUNTIME_MODE = 'LIVE_PROVIDER_WEBRTC'
$env:VOICE_PROVIDER_PROFILE = 'SARVAM_ONLY'
$env:CALLING_LLM_ENABLED = 'false'
$env:OPENAI_API_KEY = ''
$env:CALLING_PROVIDER = 'SANDBOX'
$env:CALLING_DISPATCH_MODE = 'DRY_RUN'
$env:CALLING_TELEPHONY_ENABLED = 'false'
$env:CALLING_PSTN_PILOT_MODE = 'false'
$env:CALLING_PILOT_BUDGET_LIMIT_INR = '0'
$env:CALLING_EMERGENCY_SHUTDOWN = 'false'
$env:CALLING_PROVIDER_ACCOUNT = 'default'
$env:NORTHSTAR_BACKEND_URL = 'http://127.0.0.1:8080'
$env:LIVEKIT_URL = 'ws://127.0.0.1:7880'
$env:LIVEKIT_API_KEY = $lkKey
$env:LIVEKIT_API_SECRET = $lkSecret
$env:LIVEKIT_AGENT_NAME = 'northstar-cod-agent'
$env:LIVEKIT_AGENT_HTTP_HOST = '127.0.0.1'
$env:CALLING_WEBHOOK_SECRET = $whSecret
$env:CALLING_EVIDENCE_SECRET = $evSecret
$env:SARVAM_API_KEY = $sarvamKey
$env:SARVAM_STT_MODEL = 'saaras:v4'
$env:SARVAM_STT_MODE = 'codemix'
$env:SARVAM_TTS_MODEL = 'bulbul:v4-flash'
$env:SARVAM_SPEAKER = 'simran_enhi_customer'
$env:VOICE_CAMPAIGN_ID = 'phase4d4-human-acceptance-v1'
$env:VOICE_CAMPAIGN_LOCK_LIMITS = 'true'
$env:VOICE_CAMPAIGN_BLOCK_DIAGNOSTICS = 'true'
$env:VOICE_BUDGET_LEDGER_PATH = $campaignLedger
$env:LIVE_BUDGET_LIMIT_INR = '20.00'
$env:LIVE_BUDGET_MAX_ATTEMPTS = '5'
$env:LIVE_BUDGET_MAX_CONCURRENT = '1'
$env:LIVE_BUDGET_MAX_DURATION_SEC = '90'
$env:LIVE_BUDGET_MAX_AUDIO_SEC = '75'
$env:LIVE_BUDGET_MAX_TTS_CHARS = '1200'
$env:LIVE_BUDGET_MAX_RETRIES = '0'
$env:LIVE_BUDGET_MAX_LLM_REQUESTS = '0'
$env:LIVE_BUDGET_SESSION_RESERVATION_INR = '4.00'
$env:LIVE_BUDGET_GST_RATE_PCT = '18'
$env:CALLING_SILENCE_CHECK_MS = '10000'
$env:CALLING_EMPTY_TRANSCRIPT_TIMEOUT_MS = '6000'
$env:VOICE_SERVICE_HOST = '127.0.0.1'
$env:VOICE_SERVICE_PORT = '3104'
$env:VOICE_WORKER_PID_LOCK = $workerLockFile

$procs = @()
$pgStarted = $false
$nodeExe = (Get-Command node.exe).Source
$javaExe = (Get-Command java.exe).Source

try {
    # 1. PostgreSQL 18.7 (:5433)
    if (-not (Test-PortListening 5433)) {
        Write-Output '[1/6] Starting PostgreSQL 18.7 on :5433...'
        Start-Process -FilePath "$pgBin\pg_ctl.exe" -ArgumentList @('start','-D',$pgData,'-l',(Join-Path $logDir 'postgres.log'),'-o','"-p 5433 -h 127.0.0.1"') -WindowStyle Hidden | Out-Null
        $pgStarted = $true
        $pgOk = $false
        for ($i = 0; $i -lt 120; $i++) {
            & "$pgBin\pg_isready.exe" -h 127.0.0.1 -p 5433 -d ordexa_test_db 2>$null | Out-Null
            if ($LASTEXITCODE -eq 0) { $pgOk = $true; break }
            Start-Sleep -Milliseconds 500
        }
        if (-not $pgOk) { throw 'PostgreSQL :5433 failed to become ready' }
    }
    Write-Output '[1/6] PostgreSQL 18.7 (:5433) = UP'

    # 2. Local LiveKit SFU (:7880)
    if (-not (Test-PortListening 7880)) {
        Write-Output '[2/6] Starting local LiveKit SFU on :7880...'
        $pLk = Start-Process -FilePath $lkExe -ArgumentList "--config `"$lkCfg`"" -WorkingDirectory $lkDir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDir 'livekit.log') -RedirectStandardError (Join-Path $logDir 'livekit-err.log')
        $procs += $pLk
        for ($i = 0; $i -lt 40; $i++) {
            if (Test-PortListening 7880) { break }
            Start-Sleep -Milliseconds 250
        }
        if (-not (Test-PortListening 7880)) { throw 'LiveKit SFU :7880 failed to start' }
    }
    Write-Output '[2/6] Local LiveKit SFU (:7880) = UP'

    # 3. Node Voice Gateway (:3104)
    if (-not (Test-PortListening 3104)) {
        Write-Output '[3/6] Starting Node Voice Gateway on :3104 (DRY_RUN + Phase 4D.4 campaign ledger)...'
        $pGw = Start-Process -FilePath $nodeExe -ArgumentList 'src/server.js' -WorkingDirectory $voiceDir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDir 'gateway.log') -RedirectStandardError (Join-Path $logDir 'gateway-err.log')
        $procs += $pGw
        if (-not (Wait-Http 'http://127.0.0.1:3104/health' 20)) { throw 'Voice Gateway :3104 failed to become healthy' }
    }
    Write-Output '[3/6] Node Voice Gateway (:3104) = UP'

    # 4. LiveKit Voice Worker (:8081)
    if (Test-Path -LiteralPath $workerLockFile) { Remove-Item -LiteralPath $workerLockFile -Force -ErrorAction SilentlyContinue }
    if (-not (Test-PortListening 8081)) {
        Write-Output '[4/6] Starting LiveKit Voice Worker on :8081 (SARVAM_ONLY, zero autonomous calls)...'
        $pWk = Start-Process -FilePath $nodeExe -ArgumentList 'src/livekit-worker.js start' -WorkingDirectory $voiceDir -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDir 'worker.log') -RedirectStandardError (Join-Path $logDir 'worker-err.log')
        $procs += $pWk
        if (-not (Wait-Http 'http://127.0.0.1:8081/' 45)) { throw 'LiveKit Worker :8081 failed to become healthy' }
    }
    Write-Output '[4/6] LiveKit Voice Worker (:8081) = UP'

    # 5. Spring Boot Backend (:8080)
    if (-not (Test-PortListening 8080)) {
        Write-Output '[5/6] Starting Spring Boot backend on :8080 (voice-lab enabled, pstn-pilot disabled)...'
        $jar = Join-Path $root 'server\target\ordexa-server-0.2.0-SNAPSHOT.jar'
        $javaArgs = @(
            '-jar', $jar,
            '--spring.profiles.active=dev',
            '--server.address=127.0.0.1',
            '--server.port=8080',
            '--spring.datasource.url=jdbc:postgresql://127.0.0.1:5433/ordexa_test_db',
            '--spring.datasource.username=ordexa_app',
            '--spring.datasource.password=',
            '--spring.datasource.driver-class-name=org.postgresql.Driver',
            '--spring.jpa.hibernate.ddl-auto=validate',
            '--ordexa.calling.enabled=true',
            '--ordexa.calling.provider=SANDBOX',
            '--ordexa.calling.dispatch-mode=DRY_RUN',
            '--ordexa.calling.voice-service-url=http://127.0.0.1:3104',
            "--ordexa.calling.webhook-secret=$whSecret",
            "--ordexa.calling.evidence-secret=$evSecret",
            '--ordexa.calling.voice-lab.enabled=true',
            '--ordexa.calling.pstn-pilot.enabled=false',
            "--ordexa.security.jwt.secret=$jwtSecret"
        )
        $pBe = Start-Process -FilePath $javaExe -ArgumentList $javaArgs -WorkingDirectory (Join-Path $root 'server') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDir 'backend.log') -RedirectStandardError (Join-Path $logDir 'backend-err.log')
        $procs += $pBe
        if (-not (Wait-Http 'http://127.0.0.1:8080/actuator/health' 90)) { throw 'Spring Boot :8080 failed to become healthy' }
    }
    Write-Output '[5/6] Spring Boot backend (:8080) = UP'

    # 6. React/Vite Frontend (:5173)
    if (-not (Test-PortListening 5173)) {
        Write-Output '[6/6] Starting Vite frontend on :5173...'
        $pFe = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort') -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDir 'frontend.log') -RedirectStandardError (Join-Path $logDir 'frontend-err.log')
        $procs += $pFe
        if (-not (Wait-Http 'http://127.0.0.1:5173/' 60)) { throw 'Vite frontend :5173 failed to become healthy' }
    }
    Write-Output '[6/6] Vite frontend (:5173) = UP'
    Write-Output 'PHASE4D4_STACK_READY=true URL=http://127.0.0.1:5173/dev/voice-lab CAMPAIGN=phase4d4-human-acceptance-v1 ATTEMPTS=5/5 BUDGET=INR_0/20'

    if ($StayRunning) {
        while ($true) {
            Start-Sleep -Seconds 30
        }
    }
} finally {
    if ($StayRunning) {
        foreach ($p in $procs) {
            try {
                Get-CimInstance Win32_Process -Filter "ParentProcessId = $($p.Id)" -ErrorAction SilentlyContinue | ForEach-Object {
                    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
                }
                Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
            } catch {}
        }
        if (Test-Path -LiteralPath $workerLockFile) { Remove-Item -LiteralPath $workerLockFile -Force -ErrorAction SilentlyContinue }
        if ($pgStarted) {
            & "$pgBin\pg_ctl.exe" stop -D $pgData -m fast -s -w 2>$null
        }
    }
}
