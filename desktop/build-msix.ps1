param(
    [Parameter(Mandatory)][string]$MakeAppx,
    [ValidateRange(0,65535)][int]$DevelopmentRevision = 0
)

$ErrorActionPreference = 'Stop'
$packager = (Get-Item -LiteralPath $MakeAppx).FullName
$version = (Get-Content -Raw (Join-Path $PSScriptRoot 'package.json') | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'MSIX requires a three-part Desktop version.' }
if (@($version.Split('.') | Where-Object { [int]$_ -gt 65535 }).Count) {
    throw 'Desktop version exceeds the MSIX component limit.'
}

$buildOutput = & (Join-Path $PSScriptRoot 'build-demo.ps1') -Development
$buildOutput | Select-Object -SkipLast 1 | ForEach-Object { Write-Host $_ }
$executable = Get-Item -LiteralPath ($buildOutput | Select-Object -Last 1)
$payload = $executable.Directory.FullName
$packageVersion = "$version.$DevelopmentRevision"
$appManifest = Join-Path $payload 'resources/app/package.json'
$appMetadata = Get-Content -LiteralPath $appManifest -Raw | ConvertFrom-Json
$appMetadata | Add-Member -NotePropertyName msixVersion -NotePropertyValue $packageVersion
$appMetadata | Add-Member -NotePropertyName windowsStartupTask -NotePropertyValue $true
$appMetadata | ConvertTo-Json -Compress | Set-Content -LiteralPath $appManifest -Encoding Ascii

Add-Type -AssemblyName System.Drawing
$assets = New-Item -ItemType Directory -Path (Join-Path $payload 'Assets')
foreach ($size in 44,50,150) {
    $bitmap = [System.Drawing.Bitmap]::new($size, $size)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $font = [System.Drawing.Font]::new('Segoe UI', $size * .62, 'Bold', 'Pixel')
    $brush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(229,255,69))
    $layout = [System.Drawing.StringFormat]::new()
    try {
        $graphics.Clear([System.Drawing.Color]::FromArgb(17,17,17))
        $graphics.TextRenderingHint = 'AntiAliasGridFit'
        $layout.Alignment = $layout.LineAlignment = 'Center'
        $graphics.DrawString('N', $font, $brush,
            [System.Drawing.RectangleF]::new(0,0,$size,$size), $layout)
        $bitmap.Save((Join-Path $assets.FullName "Logo$size.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $layout.Dispose()
        $brush.Dispose()
        $font.Dispose()
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

@"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
         xmlns:desktop="http://schemas.microsoft.com/appx/manifest/desktop/windows10"
         xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
         IgnorableNamespaces="uap desktop rescap">
  <Identity Name="NULLBridge.Development" Publisher="CN=NULL Bridge Development"
            Version="$packageVersion" ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>NULL Bridge Development</DisplayName>
    <PublisherDisplayName>NULL Bridge Development</PublisherDisplayName>
    <Logo>Assets\Logo50.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.19041.0" />
  </Dependencies>
  <Resources><Resource Language="en-us" /><Resource Language="ru-ru" /></Resources>
  <Applications>
    <Application Id="Bridge" Executable="$($executable.Name)" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="NULL Bridge Development" Description="NULL Bridge Development"
                          BackgroundColor="#111111" Square44x44Logo="Assets\Logo44.png"
                          Square150x150Logo="Assets\Logo150.png" />
      <Extensions>
        <desktop:Extension Category="windows.startupTask" Executable="$($executable.Name)" EntryPoint="Windows.FullTrustApplication">
          <desktop:StartupTask TaskId="NULLBridgeDesktopStartup" Enabled="false" DisplayName="NULL Bridge Development" />
        </desktop:Extension>
      </Extensions>
    </Application>
  </Applications>
  <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>
</Package>
"@ | Set-Content -LiteralPath (Join-Path $payload 'AppxManifest.xml') -Encoding UTF8

$package = "$payload.msix"
$packLog = & $packager pack /d $payload /p $package /h SHA256
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $package -PathType Leaf)) {
    throw "MakeAppx packaging failed.`n$($packLog | Select-Object -Last 15 | Out-String)"
}
$package
