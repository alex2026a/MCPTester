# MCP Tester 便携版装包脚本
#
# 注意：本脚本只装包，不编译。日常请使用 scripts/build.ps1（pnpm portable）。
# 直接运行前请确认已执行：pnpm tauri build --no-bundle
#
# 产物：artifacts/<version>/MCPTester-portable-<version>.zip
# 说明：便携版依赖系统已安装 WebView2 运行时。

[CmdletBinding()]
param(
    [string]$Version,
    [string]$OutputDir,
    [switch]$IncludeConfig
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if (-not $Version) {
    $tauriJson = Get-Content -LiteralPath (Join-Path $root 'src-tauri\tauri.conf.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $Version = [string]$tauriJson.version
}
if (-not $Version) {
    throw '未指定版本号，且无法从 src-tauri/tauri.conf.json 读取。'
}

if (-not $OutputDir) {
    $OutputDir = Join-Path $root 'artifacts'
}
if (-not [IO.Path]::IsPathRooted($OutputDir)) {
    $OutputDir = Join-Path $root $OutputDir
}

$release = Join-Path $root 'src-tauri\target\release'
$exe = Join-Path $release 'mcptester.exe'
if (-not (Test-Path -LiteralPath $exe)) {
    throw "未找到 $exe。请先运行 pnpm tauri build --no-bundle，或直接使用 pnpm portable。"
}

$exeVersion = [string](Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
if ($exeVersion -and $exeVersion -ne $Version -and $exeVersion -ne "$Version.0") {
    throw "exe 版本 $exeVersion 与目标版本 $Version 不一致，请重新编译。"
}

# staging：每次重建，避免旧配置、data、日志混入 zip
$stage = Join-Path $root 'dist-portable'
if (Test-Path -LiteralPath $stage) {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
New-Item -ItemType Directory -Path $stage | Out-Null

Copy-Item -LiteralPath $exe -Destination (Join-Path $stage 'mcptester.exe')
New-Item -ItemType File -Path (Join-Path $stage 'mcptester.portable') | Out-Null

$config = Join-Path $root 'mcptester.config.json'
$example = Join-Path $root 'mcptester.config.example.json'
$hasExample = Test-Path -LiteralPath $example
$configCopied = $false

if ($IncludeConfig -and (Test-Path -LiteralPath $config)) {
    Copy-Item -LiteralPath $config -Destination (Join-Path $stage 'mcptester.config.json')
    $configCopied = $true
    Write-Warning '便携包已带入真实 mcptester.config.json（可能含明文凭据），请谨慎分发。'
} elseif ($IncludeConfig) {
    Write-Warning '指定了 -IncludeConfig，但未找到 mcptester.config.json；将使用示例配置。'
}

if (-not $configCopied -and $hasExample) {
    Copy-Item -LiteralPath $example -Destination (Join-Path $stage 'mcptester.config.example.json')
}

if ($configCopied) {
    $configNote = '本包已包含真实 mcptester.config.json，可能含明文 token，请仅通过受控渠道分发。'
} elseif ($hasExample) {
    $configNote = '本包仅包含 mcptester.config.example.json；如需预置服务器，请把真实的 mcptester.config.json 放在 exe 同目录。'
} else {
    $configNote = '本包未包含启动配置；如需预置服务器，请把 mcptester.config.json 放在 exe 同目录。'
}

$readme = @"
MCP Tester 便携版（v$Version）
================================

1. 直接运行 mcptester.exe（无需安装）。
2. 依赖：系统需已安装 WebView2 运行时（Windows 10/11 通常已内置；缺失时请安装
   https://developer.microsoft.com/microsoft-edge/webview2/ 的 Evergreen Runtime）。
3. 便携模式：exe 同目录的 mcptester.portable 标记文件会让数据落在本目录：
   - 数据：data\mcptester.db、data\results\
   - 日志：data\logs\
   如果目录不可写（例如解压到 Program Files），会回退到
   %APPDATA%\com.mcptester.desktop，并在设置页提示。
4. 启动配置：$configNote
5. 安全提示：便携模式下服务器凭据以明文保存在 data\mcptester.db；
   请勿把含真实凭据的 data 目录对外分发。
6. 常见问题：
   - stdio 服务器启动失败：确认命令在 PATH 中（npx/uvx 等），或在编辑服务器时把
     "命令解析方式" 切换为 cmd_shell。
   - HTTP 认证失败：Authorization 值填 "Bearer <token>" 或仅 "<token>" 均可；
     可用表单内"测试连接"查看分步报告，或"事件面板 → 报文"查看协议交互。
   - 现代世代服务器不支持交互式输入（MRTR），调用会明确失败提示，属已知边界。
   - 大结果（>1MB）截断入库：结果区点"打开完整结果"查看全文。
"@
Set-Content -LiteralPath (Join-Path $stage '便携版说明.txt') -Value $readme -Encoding UTF8

$artifactDir = Join-Path $OutputDir $Version
New-Item -ItemType Directory -Path $artifactDir -Force | Out-Null

$zip = Join-Path $artifactDir "MCPTester-portable-$Version.zip"
if (Test-Path -LiteralPath $zip) {
    Remove-Item -LiteralPath $zip -Force
}

# Compress-Archive 在部分环境对构建产物会报权限错误，使用 .NET ZipFile
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stage,
    $zip,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false
)

# 校验 zip 内容，防止误带 data/ 或真实配置
$archive = [System.IO.Compression.ZipFile]::OpenRead($zip)
try {
    $entryNames = @($archive.Entries | ForEach-Object { $_.FullName })
    if ($entryNames -notcontains 'mcptester.exe') {
        throw '便携包中缺少 mcptester.exe。'
    }
    if ($entryNames -notcontains 'mcptester.portable') {
        throw '便携包中缺少 mcptester.portable 标记文件。'
    }
    if (@($entryNames | Where-Object { $_ -like 'data/*' }).Count -gt 0) {
        throw '便携包中混入了 data/ 目录，请检查 dist-portable。'
    }
    if (-not $configCopied -and ($entryNames -contains 'mcptester.config.json')) {
        throw '便携包中混入了真实 mcptester.config.json，请检查 dist-portable。'
    }
} finally {
    $archive.Dispose()
}

$sizeMB = [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 2)
Write-Host "便携版已生成：$zip（$sizeMB MB）"
