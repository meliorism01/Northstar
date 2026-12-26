param(
    [Parameter(Mandatory)]
    [ValidateSet(
        'health',
        'validate-pilot-config',
        'preflight',
        'start-lab',
        'start-pilot',
        'stop-pilot',
        'emergency-shutdown',
        'return-local'
    )]
    [string]$Action,

    [switch]$Json,
    [switch]$AuthorizeSinglePilotCall
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$voiceDir = Join-Path $root 'voice-service'
$phase0Dir = Join-Path $root 'server/target/phase0'
$pilotRuntimeDir = Join-Path $env:LOCALAPPDATA 'Northstar/runtime'
$pilotEnvFile = if ($env:NORTHSTAR_PILOT_ENV_PATH) { $env:NORTHSTAR_PILOT_ENV_PATH } else { Join-Path $env:LOCALAPPDATA 'Northstar/voice-pilot.env' }
$pilotGatewayPidFile = Join-Path $pilotRuntimeDir 'pilot-gateway.pid'
$pilotWorkerPidFile = Join-Path $pilotRuntimeDir 'pilot-worker.pid'
$pilotWorkerLockFile = Join-Path $pilotRuntimeDir 'pilot-livekit-worker.lock'
$pilotLedgerPath = Join-Path $voiceDir '.data/pstn-pilot-guard.sqlite'

New-Item -ItemType Directory -Force -Path $pilotRuntimeDir | Out-Null

function Test-PortListening([int]$port) {
    return [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

function Stop-ProcessTreeFromPidFile([string]$pidFile) {
    if (-not (Test-Path -LiteralPath $pidFile)) { return $false }
    $raw = Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    $stopped = $false
    if ($raw -and ($raw -as [int])) {
        $targetPid = [int]$raw
        $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $targetPid" -ErrorAction SilentlyContinue
        foreach ($c in $children) {
            Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue
        }
        $proc = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
        if ($proc) {
            Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
            $stopped = $true
        }
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    return $stopped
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

function Read-SafeEnvMap([string]$filePath) {
    $map = @{}
    if (-not (Test-Path -LiteralPath $filePath)) { return $map }
    Get-Content -LiteralPath $filePath | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith('#') -and $line -match '^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $map[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
        }
    }
    return $map
}

function Get-StackHealth {
    $backendStatus = 'DOWN'
    try {
        $b = Invoke-RestMethod -Uri 'http://127.0.0.1:8080/actuator/health' -TimeoutSec 2 -ErrorAction Stop
        $backendStatus = $b.status
    } catch {}

    $voiceHealth = $null
    try {
        $voiceHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:3104/health' -TimeoutSec 2 -ErrorAction Stop
    } catch {}

    $ocrStatus = 'DOWN'
    try {
        $o = Invoke-RestMethod -Uri 'http://127.0.0.1:8091/health' -TimeoutSec 2 -ErrorAction Stop
        $ocrStatus = if ($o.status) { $o.status } else { 'UP' }
    } catch {}

    $workerStatus = 'DOWN'
    try {
        $w = Invoke-WebRequest -Uri 'http://127.0.0.1:8081/' -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
        if ($w.StatusCode -eq 200) { $workerStatus = 'UP' }
    } catch {}

    $pilotWorkerAlive = $false
    if (Test-Path -LiteralPath $pilotWorkerPidFile) {
        $pPid = (Get-Content -LiteralPath $pilotWorkerPidFile -ErrorAction SilentlyContinue | Select-Object -First 1) -as [int]
        if ($pPid) { $pilotWorkerAlive = [bool](Get-Process -Id $pPid -ErrorAction SilentlyContinue) }
    }

    $pilotGatewayAlive = $false
    if (Test-Path -LiteralPath $pilotGatewayPidFile) {
        $gPid = (Get-Content -LiteralPath $pilotGatewayPidFile -ErrorAction SilentlyContinue | Select-Object -First 1) -as [int]
        if ($gPid) { $pilotGatewayAlive = [bool](Get-Process -Id $gPid -ErrorAction SilentlyContinue) }
    }

    return [PSCustomObject]@{
        Postgres5433         = (Test-PortListening 5433)
        SpringBoot8080       = $backendStatus
        FrontendVite5173     = (Test-PortListening 5173)
        OcrService8091       = $ocrStatus
        VoiceGateway3104     = if ($voiceHealth) { $voiceHealth.status } else { 'DOWN' }
        VoiceDispatchMode    = if ($voiceHealth) { $voiceHealth.dispatchMode } else { 'N/A' }
        TelephonyStatus      = if ($voiceHealth) { $voiceHealth.telephonyStatus } else { 'N/A' }
        PstnPilotModeActive  = if ($voiceHealth) { [bool]$voiceHealth.pstnPilotMode } else { $false }
        LocalLiveKit7880     = (Test-PortListening 7880)
        LiveKitWorker8081    = $workerStatus
        PilotGatewayRunning  = $pilotGatewayAlive
        PilotWorkerRunning   = $pilotWorkerAlive
        PilotEnvFileExists   = (Test-Path -LiteralPath $pilotEnvFile)
    }
}

switch ($Action) {
    'health' {
        $h = Get-StackHealth
        if ($Json) {
            $h | ConvertTo-Json -Depth 4
        } else {
            $h | Format-List
        }
        exit 0
    }

    'validate-pilot-config' {
        $nodeArgs = @('scripts/livekit-vobiz-preflight.mjs', '--offline', '--pilot-env', $pilotEnvFile)
        if ($Json) { $nodeArgs += '--json' }
        Push-Location $voiceDir
        try {
            & node.exe @nodeArgs
            exit $LASTEXITCODE
        } finally {
            Pop-Location
        }
    }

    'preflight' {
        $nodeArgs = @('scripts/livekit-vobiz-preflight.mjs', '--pilot-env', $pilotEnvFile)
        if ($Json) { $nodeArgs += '--json' }
        Push-Location $voiceDir
        try {
            & node.exe @nodeArgs
            exit $LASTEXITCODE
        } finally {
            Pop-Location
        }
    }

    'stop-pilot' {
        $stoppedWorker = Stop-ProcessTreeFromPidFile $pilotWorkerPidFile
        $stoppedGw = Stop-ProcessTreeFromPidFile $pilotGatewayPidFile
        if (Test-Path -LiteralPath $pilotWorkerLockFile) {
            Remove-Item -LiteralPath $pilotWorkerLockFile -Force -ErrorAction SilentlyContinue
        }
        [PSCustomObject]@{
            Action             = 'stop-pilot'
            PilotWorkerStopped = $stoppedWorker
            PilotGatewayStopped = $stoppedGw
            PilotStatus        = 'STOPPED'
        }
        exit 0
    }

    'emergency-shutdown' {
        # 1. Immediately terminate any running pilot worker/gateway processes
        $stoppedWorker = Stop-ProcessTreeFromPidFile $pilotWorkerPidFile
        $stoppedGw = Stop-ProcessTreeFromPidFile $pilotGatewayPidFile
        if (Test-Path -LiteralPath $pilotWorkerLockFile) {
            Remove-Item -LiteralPath $pilotWorkerLockFile -Force -ErrorAction SilentlyContinue
        }

        # 2. Persist emergency shutdown in isolated pstn-pilot-guard.sqlite via Node (never touches live-budget-guard.sqlite)
        $inlineJs = @"
import { openPstnPilotGuard } from './src/lib/telephony-config.js';
const g = openPstnPilotGuard(process.argv[1]);
try {
  const st = g.triggerEmergencyShutdown('Emergency shutdown invoked via telephony-ops.ps1');
  console.log(JSON.stringify({ ok: true, emergencyShutdown: st.emergencyShutdown, activeCalls: st.activeCalls }));
} finally {
  g.close();
}
"@
        Push-Location $voiceDir
        try {
            $ledgerRes = & node.exe --input-type=module -e $inlineJs $pilotLedgerPath
        } finally {
            Pop-Location
        }

        [PSCustomObject]@{
            Action              = 'emergency-shutdown'
            EmergencyShutdown   = $true
            PilotWorkerStopped  = $stoppedWorker
            PilotGatewayStopped = $stoppedGw
            PilotLedgerUpdate   = $ledgerRes
            LocalVoiceLabIntact = $true
        }
        exit 0
    }

    'start-lab' {
        # Ensure pilot processes are stopped before starting local browser Voice Lab
        [void](Stop-ProcessTreeFromPidFile $pilotWorkerPidFile)
        [void](Stop-ProcessTreeFromPidFile $pilotGatewayPidFile)
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'voice-lab-stack.ps1') -Action start
        exit $LASTEXITCODE
    }

    'return-local' {
        [void](Stop-ProcessTreeFromPidFile $pilotWorkerPidFile)
        [void](Stop-ProcessTreeFromPidFile $pilotGatewayPidFile)
        if (Test-Path -LiteralPath $pilotWorkerLockFile) {
            Remove-Item -LiteralPath $pilotWorkerLockFile -Force -ErrorAction SilentlyContinue
        }

        # Ensure standard DRY_RUN voice gateway on :3104 is running
        $startSvcScript = Join-Path $phase0Dir 'start-service.ps1'
        if (-not (Test-PortListening 3104) -and (Test-Path -LiteralPath $startSvcScript)) {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $startSvcScript -Service voice | Out-Null
            Start-Sleep -Milliseconds 600
        }

        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'voice-lab-stack.ps1') -Action start | Out-Null
        Start-Sleep -Milliseconds 500
        $h = Get-StackHealth
        [PSCustomObject]@{
            Action            = 'return-local'
            DispatchMode      = $h.VoiceDispatchMode
            TelephonyStatus   = $h.TelephonyStatus
            PstnPilotMode     = $h.PstnPilotModeActive
            LocalLiveKit7880  = $h.LocalLiveKit7880
            LiveKitWorker8081 = $h.LiveKitWorker8081
        }
        exit 0
    }

    'start-pilot' {
        if (-not $AuthorizeSinglePilotCall) {
            Write-Error 'PILOT_START_BLOCKED: Explicit -AuthorizeSinglePilotCall flag is required. Phase 4B.2 prohibits live PSTN calls until provider eligibility and spend are explicitly authorized.'
            exit 1
        }
        if (-not (Test-Path -LiteralPath $pilotEnvFile)) {
            Write-Error "PILOT_START_BLOCKED: Missing private pilot configuration at $pilotEnvFile"
            exit 1
        }

        Push-Location $voiceDir
        try {
            $rawPreflight = & node.exe scripts/livekit-vobiz-preflight.mjs --json --pilot-env $pilotEnvFile
            $pf = $rawPreflight | ConvertFrom-Json
        } finally {
            Pop-Location
        }

        if ($pf.overallStatus -ne 'READY_FOR_AUTHORIZED_PILOT') {
            $codes = ($pf.blockers | ForEach-Object { $_.code }) -join ', '
            Write-Error "PILOT_START_BLOCKED: Preflight status is $($pf.overallStatus) (must be READY_FOR_AUTHORIZED_PILOT). Blockers: $codes"
            exit 1
        }

        $pilotMap = Read-SafeEnvMap $pilotEnvFile
        if ($pilotMap['CALLING_TELEPHONY_ENABLED'] -ne 'true' -or $pilotMap['CALLING_PSTN_PILOT_MODE'] -ne 'true') {
            Write-Error 'PILOT_START_BLOCKED: CALLING_TELEPHONY_ENABLED=true and CALLING_PSTN_PILOT_MODE=true must be explicitly enabled in voice-pilot.env.'
            exit 1
        }

        # Stop local Voice Lab worker/SFU first so zero duplicate workers exist on :8081
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'voice-lab-stack.ps1') -Action stop | Out-Null
        [void](Stop-ProcessTreeFromPidFile $pilotWorkerPidFile)
        [void](Stop-ProcessTreeFromPidFile $pilotGatewayPidFile)

        # Stop any local DRY_RUN voice gateway on :3104 before starting isolated AUTHORIZED_PSTN_PILOT gateway
        $phase0VoicePidFile = Join-Path $phase0Dir 'voice.pid'
        [void](Stop-ProcessTreeFromPidFile $phase0VoicePidFile)
        $existing3104 = @(Get-NetTCPConnection -LocalPort 3104 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
        foreach ($gwPid in $existing3104) {
            Stop-Process -Id $gwPid -Force -ErrorAction SilentlyContinue
        }
        for ($i = 0; $i -lt 20; $i++) {
            if (-not (Test-PortListening 3104)) { break }
            Start-Sleep -Milliseconds 150
        }
        if (Test-PortListening 3104) {
            Write-Error 'PILOT_START_BLOCKED: Port 3104 is still occupied after stopping local voice gateway.'
            exit 1
        }

        $serverEnvPath = Resolve-AuthorizedEnvFile 'NORTHSTAR_SERVER_ENV_PATH' 'server/.env'
        $labEnvPath = Resolve-AuthorizedEnvFile 'NORTHSTAR_VOICE_LAB_ENV_PATH' 'server/target/phase0/voice-lab.env'
        $voiceEnvPath = Resolve-AuthorizedEnvFile 'NORTHSTAR_VOICE_ENV_PATH' 'voice-service/.env'
        $serverMap = Read-SafeEnvMap $serverEnvPath
        $labMap = Read-SafeEnvMap $labEnvPath
        $voiceMap = Read-SafeEnvMap $voiceEnvPath

        foreach ($k in @('CALLING_WEBHOOK_SECRET', 'CALLING_EVIDENCE_SECRET', 'NORTHSTAR_BACKEND_URL')) {
            $val = if ($serverMap[$k]) { $serverMap[$k] } else { $labMap[$k] }
            if ($val) { [Environment]::SetEnvironmentVariable($k, $val, 'Process') }
        }
        foreach ($k in @('VOICE_PROVIDER_PROFILE', 'SARVAM_API_KEY', 'SARVAM_STT_MODEL', 'SARVAM_STT_MODE', 'SARVAM_TTS_MODEL', 'SARVAM_SPEAKER')) {
            if ($voiceMap[$k]) { [Environment]::SetEnvironmentVariable($k, $voiceMap[$k], 'Process') }
        }
        foreach ($kv in $pilotMap.GetEnumerator()) {
            if ($kv.Value -ne '') { [Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, 'Process') }
        }
        $env:VOICE_ENV_PROFILE = 'AUTHORIZED_PSTN_PILOT'
        $env:VOICE_RUNTIME_MODE = 'LIVE_PROVIDER_WEBRTC'
        $env:VOICE_LAB_ENABLED = 'false'
        $env:VOICE_SERVICE_HOST = '127.0.0.1'
        $env:VOICE_SERVICE_PORT = '3104'
        $env:VOICE_WORKER_PID_LOCK = $pilotWorkerLockFile
        $env:LIVEKIT_AGENT_NAME = 'northstar-cod-agent'
        $env:LIVEKIT_AGENT_HTTP_HOST = '127.0.0.1'

        $nodeExe = (Get-Command node.exe).Source
        $gwProc = Start-Process -WindowStyle Hidden -FilePath $nodeExe -ArgumentList 'src/server.js' -WorkingDirectory $voiceDir -RedirectStandardOutput (Join-Path $pilotRuntimeDir 'pilot-gateway.log') -RedirectStandardError (Join-Path $pilotRuntimeDir 'pilot-gateway-error.log') -PassThru
        $gwProc.Id | Set-Content -LiteralPath $pilotGatewayPidFile

        $gwReady = $false
        for ($i = 0; $i -lt 30; $i++) {
            try {
                $gwHealth = Invoke-RestMethod -Uri 'http://127.0.0.1:3104/health' -TimeoutSec 2 -ErrorAction Stop
                if ($gwHealth.status -eq 'UP' -and [bool]$gwHealth.pstnPilotMode) {
                    $gwReady = $true
                    break
                }
            } catch {}
            Start-Sleep -Milliseconds 250
        }
        if (-not $gwReady) {
            [void](Stop-ProcessTreeFromPidFile $pilotGatewayPidFile)
            Write-Error 'PILOT_START_FAILED: Pilot voice gateway (:3104) did not become healthy with pstnPilotMode=true.'
            exit 1
        }

        $workerProc = Start-Process -WindowStyle Hidden -FilePath $nodeExe -ArgumentList 'src/livekit-worker.js start' -WorkingDirectory $voiceDir -RedirectStandardOutput (Join-Path $pilotRuntimeDir 'pilot-worker.log') -RedirectStandardError (Join-Path $pilotRuntimeDir 'pilot-worker-error.log') -PassThru
        $workerProc.Id | Set-Content -LiteralPath $pilotWorkerPidFile

        $workerReady = $false
        for ($i = 0; $i -lt 40; $i++) {
            try {
                $wResp = Invoke-WebRequest -Uri 'http://127.0.0.1:8081/' -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
                if ($wResp.StatusCode -eq 200) {
                    $workerReady = $true
                    break
                }
            } catch {}
            Start-Sleep -Milliseconds 250
        }
        if (-not $workerReady) {
            [void](Stop-ProcessTreeFromPidFile $pilotWorkerPidFile)
            [void](Stop-ProcessTreeFromPidFile $pilotGatewayPidFile)
            Write-Error 'PILOT_START_FAILED: Pilot LiveKit worker (:8081) did not become healthy.'
            exit 1
        }

        [PSCustomObject]@{
            Action           = 'start-pilot'
            PilotGatewayPid  = $gwProc.Id
            PilotWorkerPid   = $workerProc.Id
            GatewayPort      = 3104
            WorkerHealthPort = 8081
            Profile          = 'AUTHORIZED_PSTN_PILOT'
        }
        exit 0
    }
}
