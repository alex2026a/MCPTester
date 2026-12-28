# ---------------------------------------------------------------------------
# MCP Tester headless 启动自检
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/smoke.ps1 `
#       -ExePath "src-tauri\target\release\mcptester.exe"
#
# 仅验证：数据目录、日志初始化、数据库迁移。不启动 WebView2。
# ---------------------------------------------------------------------------
param(
    [Parameter(Mandatory = $true)]
    [string]$ExePath
)

$ErrorActionPreference = 'Stop'

$exe = (Resolve-Path -LiteralPath $ExePath).Path
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    throw "找不到 exe: $ExePath"
}

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("mcptester-smoke-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
$stdout = Join-Path $temp 'stdout.log'
$stderr = Join-Path $temp 'stderr.log'

try {
    $env:MCPTESTER_DATA_DIR = $temp
    $process = Start-Process -FilePath $exe `
        -ArgumentList '--smoke-test' `
        -PassThru -Wait `
        -RedirectStandardOutput $stdout `
        -RedirectStandardError $stderr

    if ($process.ExitCode -ne 0) {
        Write-Host "smoke 失败：退出码 $($process.ExitCode)"
        if (Test-Path -LiteralPath $stderr) { Get-Content -LiteralPath $stderr }
        exit 1
    }

    $db = Join-Path $temp 'mcptester.db'
    if (-not (Test-Path -LiteralPath $db)) {
        Write-Host "smoke 失败：未生成 $db"
        exit 1
    }

    $logDir = Join-Path $temp 'logs'
    $log = Get-ChildItem -LiteralPath $logDir -Filter 'mcptester.log*' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending |
        Select-Object -First 1
    if (-not $log) {
        Write-Host "smoke 失败：未生成日志"
        exit 1
    }

    $logText = Get-Content -Raw -LiteralPath $log.FullName
    if ($logText -notmatch 'MCPTESTER_SMOKE_OK') {
        Write-Host "smoke 失败：日志缺少 MCPTESTER_SMOKE_OK"
        exit 1
    }

    if (Test-Path -LiteralPath $stderr) {
        $errText = Get-Content -Raw -LiteralPath $stderr
        if ($errText -match 'panicked at') {
            Write-Host "smoke 失败：stderr 出现 panic"
            exit 1
        }
    }

    Write-Host "smoke 通过：$exe"
}
finally {
    Remove-Item Env:MCPTESTER_DATA_DIR -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
