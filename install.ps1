# Installs the X-Port native messaging host and its Chromium manifests on Windows.
# Release layout only: expects xport.exe and extension\ next to this script.
# Idempotent: safe to run again after the folder moves.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$sourceExe = Join-Path $root 'xport.exe'
$sourceExtension = Join-Path $root 'extension'

if (-not (Test-Path -LiteralPath $sourceExe)) {
    Write-Error "install: $sourceExe not found (this installer only works from a release folder)"
    exit 1
}
if (-not (Test-Path -LiteralPath $sourceExtension)) {
    Write-Error "install: $sourceExtension not found"
    exit 1
}

$dest = Join-Path $env:LOCALAPPDATA 'X-Port'
New-Item -ItemType Directory -Path $dest -Force | Out-Null

# Copy the program and the extension next to the data, replacing an older copy.
Copy-Item -LiteralPath $sourceExe -Destination (Join-Path $dest 'xport.exe') -Force

$extDest = Join-Path $dest 'extension'
if (Test-Path -LiteralPath $extDest) { Remove-Item -LiteralPath $extDest -Recurse -Force }
Copy-Item -LiteralPath $sourceExtension -Destination $extDest -Recurse -Force

# Chrome starts hosts with a bare PATH, so the manifest points at a wrapper with absolute paths.
$hostCmd = Join-Path $dest 'xport-host.cmd'
$hostCmdBody = "@echo off`r`n`"%~dp0xport.exe`" host %*`r`n"
[System.IO.File]::WriteAllText($hostCmd, $hostCmdBody)

$manifest = Join-Path $dest 'dev.xport.host.json'
$manifestBody = [ordered]@{
    name            = 'dev.xport.host'
    description     = 'X-Port local capture host'
    path            = $hostCmd
    type            = 'stdio'
    allowed_origins = @('chrome-extension://mdandgpabfjddaadkaacknhdcbgpjmao/')
} | ConvertTo-Json
# Chrome rejects a BOM, so write UTF-8 without one.
[System.IO.File]::WriteAllText($manifest, $manifestBody)

# Each Chromium browser reads host manifests from its own registry key, so register in all of them.
$keys = @(
    'Software\Google\Chrome\NativeMessagingHosts\dev.xport.host',
    'Software\Chromium\NativeMessagingHosts\dev.xport.host',
    'Software\Microsoft\Edge\NativeMessagingHosts\dev.xport.host',
    'Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\dev.xport.host',
    'Software\Vivaldi\NativeMessagingHosts\dev.xport.host'
)
foreach ($key in $keys) {
    $full = "HKCU:\$key"
    New-Item -Path $full -Force | Out-Null
    Set-ItemProperty -Path $full -Name '(Default)' -Value $manifest
    Write-Host "registered host:   $full"
}

Write-Host "installed host:    $manifest"
Write-Host "installed program: $(Join-Path $dest 'xport.exe')"

# Make `xport` runnable from a new shell by adding the folder to the user PATH.
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($null -eq $userPath) { $userPath = '' }
$onPath = $false
foreach ($entry in $userPath.Split(';')) {
    if ($entry.Trim().TrimEnd('\') -ieq $dest.TrimEnd('\')) { $onPath = $true }
}
if ($onPath) {
    Write-Host "PATH:              already has $dest"
} else {
    $newPath = if ($userPath.Trim() -eq '') { $dest } else { $userPath.TrimEnd(';') + ';' + $dest }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "PATH:              added $dest (open a new terminal)"
}

Write-Host ''
Write-Host 'Load this folder at chrome://extensions (Developer mode, then Load unpacked):'
Write-Host "  $extDest"
Write-Host ''

# Optional pool setup. Enter skips. Never print the token back.
if (-not [Console]::IsInputRedirected) {
    $serverUrl = Read-Host 'Server URL (Enter to skip)'
    $serverUrl = $serverUrl.Trim()
    if ($serverUrl -ne '') {
        $secure = Read-Host 'Token (Enter to skip)' -AsSecureString
        # The unmanaged copy of the token is wiped whatever happens next.
        $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        try {
            $token = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
            if ($token -ne '') {
                $exe = Join-Path $dest 'xport.exe'
                # On stdin, never on the command line, where any user could read it from the process list.
                $token | & $exe connect $serverUrl
                if ($LASTEXITCODE -eq 0) {
                    Write-Host "connected:         $serverUrl"
                } else {
                    Write-Warning "install: could not connect to $serverUrl"
                }
            } else {
                # Enter at the token prompt skips the pool: it never asks a second time.
                Write-Host 'skipped pool setup: no token'
            }
        } finally {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
            $token = $null
            $secure = $null
        }
    }
}
