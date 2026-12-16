# windows-installer.ps1 - Compile Moggcord-Installer.exe
# Usage: .\scripts\build\windows-installer.ps1
# Builds the Rust installer in installer/ with the desktop build embedded.

$ErrorActionPreference = "Stop"
$Root   = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
$SrcDir = Join-Path $Root "installer-src"
$OutDir = Join-Path $Root "release\installer"
$OutExe = Join-Path $OutDir "Moggcord-Installer.exe"

Write-Host ""
Write-Host "  [Moggcord] Compiling installer..." -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# The installer is written in Rust (installer/). It needs the stable Rust
# toolchain with the MSVC target and the Visual Studio C++ build tools.
$cargo = Get-Command cargo -ErrorAction SilentlyContinue
if (-not $cargo -and (Test-Path (Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe"))) {
    $cargo = Get-Command (Join-Path $env:USERPROFILE ".cargo\bin\cargo.exe")
}
if (-not $cargo) {
    Write-Host "  [ERROR] Rust is required to build Moggcord-Installer.exe." -ForegroundColor Red
    Write-Host ""
    Write-Host "  Install with winget:" -ForegroundColor Yellow
    Write-Host "    winget install Rustlang.Rustup" -ForegroundColor White
    Write-Host '    winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"' -ForegroundColor White
    Write-Host "  Then open a NEW terminal and run this script again." -ForegroundColor Yellow
    exit 1
}
Write-Host "  [1/1] cargo build (Rust installer)..." -ForegroundColor DarkGray

# Always embed the freshest dist zip so offline installs still work as a fallback.
$distZip = Join-Path $Root "release\installer\moggcord-dist.zip"
$embeddedZip = Join-Path $SrcDir "moggcord-dist.zip"
$distDesktop = Join-Path $Root "dist\desktop"
$packageVersion = (Get-Content -LiteralPath (Join-Path $Root "package.json") -Raw | ConvertFrom-Json).version

& node (Join-Path $Root "scripts\build\verify-release.mjs")
if ($LASTEXITCODE -ne 0) { throw "The desktop build does not match package.json. Build again before packaging." }

if (Test-Path (Join-Path $distDesktop "patcher.js")) {
    Write-Host "  [info] Building moggcord-dist.zip from dist\desktop..." -ForegroundColor DarkGray
    if (Test-Path -LiteralPath $distZip) {
        $resolvedZip = [IO.Path]::GetFullPath($distZip)
        if ([IO.Path]::GetDirectoryName($resolvedZip) -ne [IO.Path]::GetFullPath($OutDir)) { throw "Unexpected archive path" }
        Remove-Item -LiteralPath $resolvedZip -Force
    }
    Add-Type -Assembly System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        (Resolve-Path $distDesktop).Path,
        (Join-Path (Resolve-Path (Split-Path $distZip -Parent)).Path "moggcord-dist.zip"),
        [System.IO.Compression.CompressionLevel]::Optimal,
        $false
    )
}

if (Test-Path $distZip) {
    Copy-Item $distZip $embeddedZip -Force
    Write-Host "  [info] Embedded dist zip refreshed for offline fallback." -ForegroundColor DarkGray
} elseif (Test-Path $embeddedZip) {
    Write-Host "  [warn] No fresh dist zip found; keeping existing embedded zip." -ForegroundColor Yellow
} else {
    Write-Host "  [ERROR] No moggcord-dist.zip to embed. Run pnpm build first." -ForegroundColor Red
    exit 1
}

$workspace = Join-Path $Root "installer"
# Cargo reports progress on stderr, which Windows PowerShell would treat as an error.
$ErrorActionPreference = "Continue"
& $cargo.Source build --release --locked --manifest-path (Join-Path $workspace "Cargo.toml") -p moggcord-installer
$cargoExit = $LASTEXITCODE
$ErrorActionPreference = "Stop"
if ($cargoExit -ne 0) {
    Write-Host "  [ERROR] cargo build failed." -ForegroundColor Red
    exit 1
}
Copy-Item (Join-Path $workspace "target\release\moggcord-installer.exe") $OutExe -Force

# Result
if (Test-Path $OutExe) {
    $verificationFile = Join-Path $OutDir "installer-verification.json"
    $verificationProcess = Start-Process -FilePath $OutExe `
        -ArgumentList @('--verify-bundle', '--report', ('"' + $verificationFile + '"')) `
        -WindowStyle Hidden -PassThru
    if (-not $verificationProcess.WaitForExit(30000)) {
        $verificationProcess.Kill()
        throw "Installer verification timed out."
    }
    if ($verificationProcess.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $verificationFile)) {
        throw "Installer verification failed."
    }
    $verification = Get-Content -LiteralPath $verificationFile -Raw | ConvertFrom-Json
    if ($verification.version -ne $packageVersion) { throw "The embedded installer version is incorrect." }
    $size = [math]::Round((Get-Item $OutExe).Length / 1KB, 0)
    Write-Host ""
    Write-Host "  OK  Moggcord-Installer.exe compiled ($size KB)" -ForegroundColor Green
    Write-Host "    -> $OutExe" -ForegroundColor DarkGray
    Write-Host ""
} else {
    Write-Host "  [ERROR] Moggcord-Installer.exe not found after compilation." -ForegroundColor Red
    exit 1
}
