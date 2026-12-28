param(
    [Parameter(Mandatory)]
    [ValidateSet('start', 'stop', 'status')]
    [string]$Action,

    [ValidateSet('LOCAL_WEBRTC_FAKE_PROVIDERS', 'LIVE_PROVIDER_WEBRTC')]
    [string]$RuntimeMode = ''
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$phase0Dir = Join-Path $root 'server/target/phase0'
$lkDir = Join-Path $phase0Dir 'livekit'
$lkExe = Join-Path $lkDir 'livekit-server.exe'
$lkCfg = Join-Path $lkDir 'livekit-local.yaml'
$labEnvFile = Join-Path $phase0Dir 'voice-lab.env'

New-Item -ItemType Directory -Force -Path $lkDir | Out-Null

function New-RandomHexSecret([int]$bytes = 24) {
    $buf = New-Object byte[] $bytes
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
    return 'nslocal_' + ([System.BitConverter]::ToString($buf).Replace('-', '').ToLowerInvariant())
}

function Resolve-AuthorizedEnvFile([string]$explicitEnvVar, [string]$relativePath) {
    $explicit = [Environment]::GetEnvironmentVariable($explicitEnvVar)
    if ($explicit -and (Test-Path -LiteralPath $explicit)) {
        return $explicit
    }
    $localPath = Join-Path $root $relativePath
    if (Test-Path -LiteralPath $localPath) {
        return $localPath
    }
    try {
        $commonDir = (& git -C $root rev-parse --git-common-dir 2>$null | Select-Object -First 1)
        if ($commonDir) {
            $resolvedCommon = if ([System.IO.Path]::IsPathRooted($commonDir)) { $commonDir } else { Join-Path $root $commonDir }
            $primaryRoot = Split-Path -Parent (Resolve-Path -LiteralPath $resolvedCommon).Path
            $candidate = Join-Path $primaryRoot $relativePath
            if (Test-Path -LiteralPath $candidate) {
                return $candidate
            }
        }
    } catch {}
    return $localPath
}

function Ensure-VoiceLabSecrets {
    $serverEnvPath = Resolve-AuthorizedEnvFile 'NORTHSTAR_SERVER_ENV_PATH' 'server/.env'
    $serverSecrets = @{}
    if (Test-Path $serverEnvPath) {
        Get-Content -LiteralPath $serverEnvPath | ForEach-Object {
            if ($_ -match '^([A-Z0-9_]+)=(.*)$') {
                $serverSecrets[$Matches[1]] = $Matches[2]
            }
        }
    }
    $voiceEnvPath = Resolve-AuthorizedEnvFile 'NORTHSTAR_VOICE_ENV_PATH' 'voice-service/.env'
    $voiceSecrets = @{}
    if (Test-Path $voiceEnvPath) {
        Get-Content -LiteralPath $voiceEnvPath | ForEach-Object {
            if ($_ -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') {
                $voiceSecrets[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
            }
        }
    }
    if (-not (Test-Path $labEnvFile)) {
        $lkKey = 'APInorthstarlocal'
        $lkSecret = New-RandomHexSecret 24
        $whSecret = if ($serverSecrets['CALLING_WEBHOOK_SECRET']) { $serverSecrets['CALLING_WEBHOOK_SECRET'] } else { New-RandomHexSecret 24 }
        $evSecret = if ($serverSecrets['CALLING_EVIDENCE_SECRET'] -and $serverSecrets['CALLING_EVIDENCE_SECRET'] -ne $whSecret) { $serverSecrets['CALLING_EVIDENCE_SECRET'] } else { New-RandomHexSecret 24 }
        @(
            "LIVEKIT_URL=ws://127.0.0.1:7880",
            "LIVEKIT_API_KEY=$lkKey",
            "LIVEKIT_API_SECRET=$lkSecret",
            "CALLING_WEBHOOK_SECRET=$whSecret",
            "CALLING_EVIDENCE_SECRET=$evSecret",
            "CALLING_VOICE_LAB_ENABLED=true",
            "VOICE_LAB_ENABLED=true",
            "VOICE_RUNTIME_MODE=LOCAL_WEBRTC_FAKE_PROVIDERS"
        ) | Set-Content -Path $labEnvFile -Encoding UTF8
    }
    $map = @{}
    Get-Content $labEnvFile | ForEach-Object {
        if ($_ -match '^([A-Z0-9_]+)=(.*)$') {
            $map[$Matches[1]] = $Matches[2]
        }
    }
    $campaignLocked = $env:VOICE_CAMPAIGN_LOCK_LIMITS -eq 'true'
    $allowedVoiceLabKeys = if ($campaignLocked) {
        @(
            'SARVAM_API_KEY',
            'SARVAM_STT_MODEL',
            'SARVAM_STT_MODE',
            'SARVAM_TTS_MODEL',
            'SARVAM_SPEAKER'
        )
    } else {
        @(
            'VOICE_PROVIDER_PROFILE',
            'SARVAM_API_KEY',
            'SARVAM_STT_MODEL',
            'SARVAM_STT_MODE',
            'SARVAM_TTS_MODEL',
            'SARVAM_SPEAKER',
            'OPENAI_API_KEY',
            'OPENAI_MODEL',
            'CALLING_LLM_ENABLED',
            'LIVE_BUDGET_LIMIT_INR',
            'LIVE_BUDGET_MAX_ATTEMPTS'
        )
    }
    foreach ($k in $allowedVoiceLabKeys) {
        if ($voiceSecrets.ContainsKey($k) -and $voiceSecrets[$k] -ne '') {
            $map[$k] = $voiceSecrets[$k]
        }
    }
    if ($campaignLocked) {
        $map['VOICE_PROVIDER_PROFILE'] = 'SARVAM_ONLY'
        $map['CALLING_LLM_ENABLED'] = 'false'
        $map['OPENAI_API_KEY'] = ''
    }
    # Hard-isolate local browser Voice Lab from any cloud pilot / PSTN telephony overrides
    $map['LIVEKIT_URL'] = 'ws://127.0.0.1:7880'
    $map['VOICE_ENV_PROFILE'] = 'LOCAL_VOICE_LAB'
    $map['CALLING_PROVIDER'] = 'SANDBOX'
    $map['CALLING_DISPATCH_MODE'] = 'DRY_RUN'
    $map['CALLING_TELEPHONY_ENABLED'] = 'false'
    $map['CALLING_PSTN_PILOT_MODE'] = 'false'
    $map['VOICE_LAB_ENABLED'] = 'true'
    if ($RuntimeMode) {
        $map['VOICE_RUNTIME_MODE'] = $RuntimeMode
    }
    if ($serverSecrets['CALLING_WEBHOOK_SECRET']) {
        $map['CALLING_WEBHOOK_SECRET'] = $serverSecrets['CALLING_WEBHOOK_SECRET']
    }
    if ($serverSecrets['CALLING_EVIDENCE_SECRET'] -and $serverSecrets['CALLING_EVIDENCE_SECRET'] -ne $map['CALLING_WEBHOOK_SECRET']) {
        $map['CALLING_EVIDENCE_SECRET'] = $serverSecrets['CALLING_EVIDENCE_SECRET']
    } elseif (-not $map['CALLING_EVIDENCE_SECRET'] -or $map['CALLING_EVIDENCE_SECRET'] -eq $map['CALLING_WEBHOOK_SECRET']) {
        $map['CALLING_EVIDENCE_SECRET'] = New-RandomHexSecret 24
    }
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
  $($map['LIVEKIT_API_KEY']): $($map['LIVEKIT_API_SECRET'])
logging:
  level: warn
"@ | Set-Content -Path $lkCfg -Encoding UTF8
    return $map
}

function Stop-ManagedPid([string]$pidFile) {
    if (Test-Path $pidFile) {
        $raw = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($raw -and ($raw -as [int])) {
            $targetPid = [int]$raw
            $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $targetPid" -ErrorAction SilentlyContinue
            foreach ($child in $children) {
                Stop-Process -Id $child.ProcessId -Force -ErrorAction SilentlyContinue
            }
            $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
            if ($proc) {
                Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
            }
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
}

$lkPidFile = Join-Path $phase0Dir 'livekit-server.pid'
$workerPidFile = Join-Path $phase0Dir 'livekit-worker.pid'
$workerLockFile = Join-Path $root 'voice-service/.data/livekit-worker.pid'

if ($Action -eq 'stop') {
    Stop-ManagedPid $workerPidFile
    Stop-ManagedPid $lkPidFile
    if (Test-Path $workerLockFile) { Remove-Item $workerLockFile -Force -ErrorAction SilentlyContinue }
    Write-Output 'VOICE_LAB_STACK=STOPPED'
    exit 0
}

if ($Action -eq 'status') {
    $lkListening = [bool](Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 7880 -State Listen -ErrorAction SilentlyContinue)
    $workerAlive = $false
    if (Test-Path $workerPidFile) {
        $wpid = [int](Get-Content $workerPidFile | Select-Object -First 1)
        $workerAlive = [bool](Get-Process -Id $wpid -ErrorAction SilentlyContinue)
    }
    [PSCustomObject]@{
        LiveKitServer7880 = $lkListening
        LiveKitWorkerAlive = $workerAlive
    }
    exit 0
}

if (-not (Test-Path $lkExe)) {
    throw "livekit-server.exe not found at $lkExe"
}

$secrets = Ensure-VoiceLabSecrets

if (-not (Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 7880 -State Listen -ErrorAction SilentlyContinue)) {
    $lkProc = Start-Process -WindowStyle Hidden -FilePath $lkExe -ArgumentList "--config `"$lkCfg`"" -WorkingDirectory $lkDir -RedirectStandardOutput (Join-Path $phase0Dir 'livekit-server.log') -RedirectStandardError (Join-Path $phase0Dir 'livekit-server-error.log') -PassThru
    $lkProc.Id | Set-Content $lkPidFile
    for ($i = 0; $i -lt 25; $i++) {
        if (Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 7880 -State Listen -ErrorAction SilentlyContinue) { break }
        Start-Sleep -Milliseconds 250
    }
}

Stop-ManagedPid $workerPidFile
if (Test-Path $workerLockFile) { Remove-Item $workerLockFile -Force -ErrorAction SilentlyContinue }

foreach ($kv in $secrets.GetEnumerator()) {
    [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, 'Process')
}
$env:NORTHSTAR_BACKEND_URL = 'http://127.0.0.1:8080'
$env:CALLING_PROVIDER_ACCOUNT = 'default'
$env:LIVEKIT_AGENT_NAME = 'northstar-cod-agent'
$env:LIVEKIT_AGENT_HTTP_HOST = '127.0.0.1'
$env:VOICE_WORKER_PID_LOCK = $workerLockFile

$nodeExe = (Get-Command node.exe).Source
$workerProc = Start-Process -WindowStyle Hidden -FilePath $nodeExe -ArgumentList 'src/livekit-worker.js start' -WorkingDirectory (Join-Path $root 'voice-service') -RedirectStandardOutput (Join-Path $phase0Dir 'livekit-worker.log') -RedirectStandardError (Join-Path $phase0Dir 'livekit-worker-error.log') -PassThru
$workerProc.Id | Set-Content $workerPidFile

[PSCustomObject]@{
    LiveKitPort = 7880
    WorkerPid = $workerProc.Id
    Mode = $env:VOICE_RUNTIME_MODE
}
