param(
  [string[]]$Files = @(
    "index.html",
    "styles.css",
    "app.js",
    "data.js",
    "manifest.webmanifest",
    "service-worker.js",
    "README.md"
  )
)

$ErrorActionPreference = "Stop"
$workspace = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$destination = Join-Path $workspace ".backups\$stamp"
New-Item -ItemType Directory -Path $destination -Force | Out-Null

foreach ($relativePath in $Files) {
  $source = Join-Path $workspace $relativePath
  if (-not (Test-Path -LiteralPath $source)) { continue }
  $target = Join-Path $destination $relativePath
  $targetDirectory = Split-Path -Parent $target
  New-Item -ItemType Directory -Path $targetDirectory -Force | Out-Null
  Copy-Item -LiteralPath $source -Destination $target -Recurse
}

Write-Output "Backup created: $destination"
