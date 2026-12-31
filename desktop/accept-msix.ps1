param(
    [Parameter(Mandatory)][string]$BasePackage,
    [Parameter(Mandatory)][string]$UpdatePackage,
    [Parameter(Mandatory)][string]$SignTool
)

$ErrorActionPreference = 'Stop'
$lab = Join-Path $env:TEMP ('nb-msix-accept-' + [guid]::NewGuid())
$inbox = (New-Item -ItemType Directory -Path (Join-Path $lab 'in') -Force).FullName
$outbox = (New-Item -ItemType Directory -Path (Join-Path $lab 'out')).FullName

foreach ($asset in @{
    'base.msix' = $BasePackage
    'update.msix' = $UpdatePackage
    'signtool.exe' = $SignTool
}.GetEnumerator()) {
    $destination = Join-Path $inbox $asset.Key
    Copy-Item -LiteralPath $asset.Value -Destination $destination
    if ((Get-FileHash -LiteralPath $asset.Value).Hash -cne (Get-FileHash -LiteralPath $destination).Hash) {
        throw "Staging hash mismatch: $($asset.Key)"
    }
}

@'
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or !(Test-Path -LiteralPath 'C:\NB0\base.msix')) {
    throw 'Run only inside the disposable Windows Sandbox guest.'
}
function Report($stage) { Add-Content -LiteralPath 'C:\NB1\result.log' -Value $stage }

Add-Type -Namespace BridgeAcceptance -Name ProcessStatus -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern bool GetExitCodeProcess(Microsoft.Win32.SafeHandles.SafeProcessHandle process, out uint exitCode);
"@

function Start-AndCloseBridge($package) {
    Start-Process explorer.exe -ArgumentList "shell:AppsFolder\$($package.PackageFamilyName)!Bridge"
    $deadline = (Get-Date).AddSeconds(45)
    $executable = Join-Path $package.InstallLocation 'NULL Bridge Development.exe'
    do {
        Start-Sleep -Seconds 1
        $window = Get-Process -Name 'NULL Bridge Development' -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -and $_.MainWindowTitle -eq 'NULL Bridge Development' -and $_.Path -eq $executable } | Select-Object -First 1
    } until ($window -or (Get-Date) -gt $deadline)
    if (!$window) { throw 'Installed application did not open a window from its registered entry point.' }
    $handle = $window.SafeHandle
    $closeDeadline = (Get-Date).AddSeconds(20)
    while (!$window.CloseMainWindow()) {
        if ($window.HasExited -or (Get-Date) -ge $closeDeadline) { throw 'Installed window rejected the close request.' }
        Start-Sleep -Milliseconds 250
        $window.Refresh()
    }
    if (!$window.WaitForExit(20000)) { throw 'Installed process timed out during shutdown.' }
    [uint32]$code = 0
    if (![BridgeAcceptance.ProcessStatus]::GetExitCodeProcess($handle, [ref]$code)) { throw 'Exit code unavailable.' }
    if ($code -ne 0) { throw "Installed process exited with code $code." }
}

try {
    Report 'GUEST_STARTED'
    $packageName = 'NULLBridge.Development'
    if (Get-AppxPackage -Name $packageName) { throw 'Development package already installed.' }
    $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=NULL Bridge Development' -CertStoreLocation Cert:\CurrentUser\My
    $publicCert = Join-Path $env:TEMP 'null-bridge-test.cer'
    Export-Certificate -Cert $cert -FilePath $publicCert | Out-Null
    Import-Certificate -FilePath $publicCert -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
    foreach ($name in 'base.msix','update.msix') {
        $local = Join-Path $env:TEMP $name
        Copy-Item -LiteralPath "C:\NB0\$name" -Destination $local
        & C:\NB0\signtool.exe sign /fd SHA256 /sha1 $cert.Thumbprint $local >> C:\NB1\sign.log 2>&1
        if ($LASTEXITCODE -ne 0 -or (Get-AuthenticodeSignature -FilePath $local).Status -ne 'Valid') {
            throw "Signature verification failed for $name."
        }
    }
    Report 'SIGNATURES_OK'
    Add-AppxPackage -Path (Join-Path $env:TEMP 'base.msix')
    $base = Get-AppxPackage -Name $packageName
    if (!$base -or $base.Status -ne 'Ok') { throw 'Base package registration failed.' }
    Start-AndCloseBridge $base
    Report "BASE_LAUNCH_OK $($base.Version)"

    $settings = Get-ChildItem -LiteralPath "$env:LOCALAPPDATA\Packages\$($base.PackageFamilyName)" `
        -Filter 'budget-profile.json' -Recurse -File | Where-Object {
            $_.Directory.Name -eq 'dev6' -and $_.Directory.Parent.Name -eq 'bridge'
        }
    if (@($settings).Count -ne 1) { throw 'Could not identify the installed Desktop profile.' }
    $budget = Get-Content -LiteralPath $settings.FullName -Raw | ConvertFrom-Json
    $budget.daily = 100
    $budget.monthly = 200
    $budget | ConvertTo-Json | Set-Content -LiteralPath $settings.FullName -Encoding Ascii
    $profileHash = (Get-FileHash -LiteralPath $settings.FullName).Hash

    Add-AppxPackage -Path (Join-Path $env:TEMP 'update.msix')
    $updated = Get-AppxPackage -Name $packageName
    if (!$updated -or $updated.Status -ne 'Ok' -or $updated.Version -le $base.Version -or
        $updated.PackageFamilyName -ne $base.PackageFamilyName) { throw 'Update registration failed.' }
    Start-AndCloseBridge $updated
    if ((Get-FileHash -LiteralPath $settings.FullName).Hash -cne $profileHash) { throw 'Update changed the Desktop budget profile.' }
    Report "UPDATE_PROFILE_OK $($updated.Version)"
    Remove-AppxPackage -Package $updated.PackageFullName
    if (Get-AppxPackage -Name $packageName) { throw 'Package still registered after uninstall.' }
    Report 'UNINSTALL_OK'
    Report 'PASS'
} catch {
    Report ('FAIL: ' + $_.Exception.Message)
    exit 1
}
'@ | Set-Content -LiteralPath (Join-Path $inbox 'accept.ps1') -Encoding Ascii

@'
@echo off
echo BOOT>C:\NB1\boot.log
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\NB0\accept.ps1 >C:\NB1\console.log 2>&1
'@ | Set-Content -LiteralPath (Join-Path $inbox 'boot.cmd') -Encoding Ascii

$inboxXml = [Security.SecurityElement]::Escape($inbox)
$outboxXml = [Security.SecurityElement]::Escape($outbox)
$config = Join-Path $lab 'accept.wsb'
@"
<Configuration>
  <Networking>Disable</Networking><VGpu>Disable</VGpu>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <AudioInput>Disable</AudioInput><VideoInput>Disable</VideoInput><PrinterRedirection>Disable</PrinterRedirection>
  <MappedFolders>
    <MappedFolder><HostFolder>$inboxXml</HostFolder><SandboxFolder>C:\NB0</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$outboxXml</HostFolder><SandboxFolder>C:\NB1</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>cmd.exe /c C:\NB0\boot.cmd</Command></LogonCommand>
</Configuration>
"@ | Set-Content -LiteralPath $config -Encoding UTF8
$config
