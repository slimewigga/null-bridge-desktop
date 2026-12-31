param(
    [switch]$LocalPreview,
    [switch]$Development,
    [switch]$PortableZip
)

$ErrorActionPreference = 'Stop'
if ($LocalPreview -and $Development) { throw 'Select one Desktop build mode.' }
Push-Location $PSScriptRoot
try {
    if ($Development) {
        $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
        $nodeLicense = 'third-party/node-v22.22.0-LICENSE.txt'
        if ((Get-FileHash -LiteralPath $node).Hash -cne 'BAE898ADD4643FCF890A83AD8AE56E20DCE7E781CAB161A53991CEBA70C99FFB' -or
            (Get-FileHash -LiteralPath $nodeLicense).Hash -cne 'E991D81497A85BB24FC6BFFAE0A3637A6ACCD6C6BC5CE1F2C5698BD555CF9D49') {
            throw 'The bundled Windows x64 Node runtime and its license must match the recorded upstream release.'
        }
    }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Desktop build failed.' }

    $label = if ($Development) { 'Development' } elseif ($LocalPreview) { 'Preview' } else { 'Demo' }
    $appName = if ($Development) { 'null-bridge-development' } elseif ($LocalPreview) { 'null-bridge-local-preview' } else { 'null-bridge-demo' }
    $build = Join-Path $PSScriptRoot "demo-builds/NULL-Bridge-$label-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Path $build | Out-Null
    Copy-Item -Path 'node_modules/electron/dist/*' -Destination $build -Recurse
    Rename-Item -LiteralPath (Join-Path $build 'electron.exe') -NewName "NULL Bridge $label.exe"

    Copy-Item -LiteralPath '../LICENSE' -Destination (Join-Path $build 'LICENSE-NULL-BRIDGE.txt')
    $notices = New-Item -ItemType Directory -Path (Join-Path $build 'ThirdPartyLicenses')
    foreach ($dependency in 'react','react-dom','scheduler') {
        $manifest = Get-Content -LiteralPath "node_modules/$dependency/package.json" -Raw | ConvertFrom-Json
        Copy-Item -LiteralPath "node_modules/$dependency/LICENSE" -Destination (Join-Path $notices.FullName "$dependency-$($manifest.version)-LICENSE.txt")
    }

    $app = Join-Path $build 'resources/app'
    New-Item -ItemType Directory -Path (Join-Path $app 'dist') | Out-Null
    Copy-Item -LiteralPath @('main.cjs','preload.cjs','sandbox-status.cjs','index.html','dashboard.css','null-tokens.css') -Destination $app
    if ($LocalPreview -or $Development) {
        Copy-Item -LiteralPath 'local-profile.cjs' -Destination $app
        Copy-Item -LiteralPath 'create-project.mjs' -Destination $app
        $core = Join-Path $build 'resources'
        Copy-Item -LiteralPath @(
            '../desktop-status.mjs','../desktop-projects.mjs','../desktop-models.mjs',
            '../desktop-finance.mjs','../desktop-logs.mjs','../budget-policy-dev7.mjs',
            '../project-registry-dev20.mjs','../remote-access-dev235.mjs','../policy-lock.mjs',
            '../draft-dev20.mjs','../apply-dev20.mjs','../protocol-dev22.mjs',
            '../catalog.mjs','../cache.mjs','../isolate.cjs','../runtime-profile.mjs'
        ) -Destination $core
        $dev6 = New-Item -ItemType Directory -Path (Join-Path $core 'dev6')
        Copy-Item -LiteralPath @('../dev6/openrouter-receipt.mjs','../dev6/pricing.mjs') -Destination $dev6.FullName
        if ($Development) {
            & $node --no-warnings -e "require('node:sqlite')"
            if ($LASTEXITCODE -ne 0) { throw 'Node with SQLite support is required.' }
            $runtime = New-Item -ItemType Directory -Path (Join-Path $core 'runtime')
            Copy-Item -LiteralPath $node -Destination (Join-Path $runtime.FullName 'node.exe')
            Copy-Item -LiteralPath $nodeLicense -Destination $notices.FullName
            Copy-Item -LiteralPath @('offline-worker.cjs','github-settings.cjs','runtime-supervisor.cjs') -Destination $app
            Copy-Item -LiteralPath @(
                '../worker-v0.2.0.mjs','../controller-dev22.mjs','../transport-dev20.mjs',
                '../attempts.mjs','../availability.mjs','../errors.mjs','../health-db.mjs',
                '../instance-lock.mjs','../integrated-router-dev7.mjs','../job-flow.mjs',
                '../project-paths.mjs','../route-source.mjs','../router-v2.mjs','../router.mjs',
                '../selection.mjs','../smart-router.mjs','../state-dev22.mjs','../state.mjs',
                '../sync.mjs','../telemetry.mjs','../trusted-routes.mjs','../live.mjs','../runtime-stop.mjs',
                '../probe.mjs','../health.mjs'
            ) -Destination $core
            Copy-Item -LiteralPath @(
                '../dev6/budget.mjs','../dev6/providers.mjs','../dev6/router-v3.mjs'
            ) -Destination $dev6.FullName
        }
    } else {
        Copy-Item -LiteralPath 'demo-data.cjs' -Destination $app
    }
    Copy-Item -LiteralPath 'dist/dashboard.js' -Destination (Join-Path $app 'dist')
    Copy-Item -LiteralPath 'mascots' -Destination $app -Recurse
    $version = (Get-Content -Raw package.json | ConvertFrom-Json).version
    @{name=$appName;version="$version-$($label.ToLowerInvariant())";main='main.cjs';private=$true} |
        ConvertTo-Json -Compress | Set-Content -Encoding Ascii (Join-Path $app 'package.json')
    $html = Join-Path $app 'index.html'
    $markup = (Get-Content -Raw $html).Replace('<title>NULL Bridge</title>', "<title>NULL Bridge $label</title>")
    $modeAttribute = if ($Development) { 'data-preview data-development' } elseif ($LocalPreview) { 'data-preview' } else { 'data-demo' }
    $markup = $markup.Replace('<html lang=', "<html $modeAttribute lang=")
    $markup | Set-Content -Encoding Ascii $html
    if ($PortableZip) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = "$build.zip"
        $pendingZip = "$zip.partial"
        [IO.Compression.ZipFile]::CreateFromDirectory($build, $pendingZip)
        $archive = [IO.Compression.ZipFile]::OpenRead($pendingZip)
        try {
            $files = @(Get-ChildItem -LiteralPath $build -File -Recurse -Force)
            if ($archive.Entries.Count -ne $files.Count) { throw 'Portable ZIP file count mismatch.' }
            foreach ($file in $files) {
                $path = $file.FullName.Substring($build.Length + 1).Replace('\', '/')
                $entry = $archive.GetEntry($path)
                if (!$entry) { throw "Portable ZIP is missing $path." }
                $stream = $entry.Open()
                try {
                    if ((Get-FileHash -InputStream $stream).Hash -cne (Get-FileHash -LiteralPath $file.FullName).Hash) {
                        throw "Portable ZIP SHA-256 mismatch for $path."
                    }
                } finally {
                    $stream.Dispose()
                }
            }
        } finally {
            $archive.Dispose()
        }
        Move-Item -LiteralPath $pendingZip -Destination $zip
        Write-Host "Portable ZIP verified ($($files.Count) files). SHA-256: $((Get-FileHash -LiteralPath $zip).Hash)"
        $zip
    } else {
        Join-Path $build "NULL Bridge $label.exe"
    }
} finally {
    Pop-Location
}
