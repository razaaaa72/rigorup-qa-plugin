# Installs or updates the Rigorup QA plugin from this folder (Windows).
# Run it with Antigravity closed: double-click update.cmd, or run .\update.ps1 in PowerShell.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot

function Stop-WithMessage([string]$message) {
  Write-Host $message -ForegroundColor Yellow
  exit 1
}

if (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue) {
  Stop-WithMessage 'Antigravity is open. Close it completely (every window), then run update again.'
}
foreach ($tool in 'git', 'node', 'agy') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    Stop-WithMessage "$tool was not found. Install it (see README.md, Install), then run update again."
  }
}

Write-Host 'Downloading the latest version...'
git -C $here pull --ff-only
if ($LASTEXITCODE -ne 0) {
  Stop-WithMessage 'Could not download the update. Check the internet connection and your GitHub sign-in, then run update again.'
}

# Install from a clean copy without the .git folder, which Antigravity would otherwise copy too.
$stage = Join-Path ([IO.Path]::GetTempPath()) ("rigorup-qa-plugin-" + [Guid]::NewGuid().ToString('N'))
$target = Join-Path $stage 'rigorup-qa'
try {
  robocopy $here $target /E /XD (Join-Path $here '.git') /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { Stop-WithMessage 'Could not prepare the plugin files. Run update again.' }
  # Tells the plugin where this folder is, so its update notice can point here.
  [IO.File]::WriteAllText((Join-Path $target 'install-source.json'), (@{ dir = $here } | ConvertTo-Json))
  agy plugin install $target
  if ($LASTEXITCODE -ne 0) { Stop-WithMessage 'Antigravity could not install the plugin. Make sure it is closed, then run update again.' }
} finally {
  Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
}

$version = (Get-Content (Join-Path $here 'plugin.json') -Raw | ConvertFrom-Json).version
Write-Host "Rigorup QA plugin $version is installed. Open Antigravity again; you stay signed in." -ForegroundColor Green
