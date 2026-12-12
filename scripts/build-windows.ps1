param(
  [Parameter(Mandatory=$true)][string]$Output,
  [Parameter(Mandatory=$true)][string]$InnoCompiler
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$Output = [IO.Path]::GetFullPath($Output)
$InnoCompiler = [IO.Path]::GetFullPath($InnoCompiler)
if (Test-Path -LiteralPath $Output) { throw 'Output must be a new directory' }
if (!(Test-Path -LiteralPath $InnoCompiler -PathType Leaf)) { throw 'ISCC.exe required' }
$python = (Get-Command python -CommandType Application).Source
$node = (Get-Command node -CommandType Application).Source
$pnpm = (Get-Command pnpm).Source
if ((& $pnpm --version) -ne '10.20.0') { throw 'pnpm 10.20.0 required' }
New-Item -ItemType Directory -Path $Output | Out-Null
$archive = Join-Path $Output 'runtime.zip'
$stage = Join-Path $Output 'stage'
$payload = Join-Path $Output 'payload'
$release = Join-Path $Output 'release'
New-Item -ItemType Directory -Path $release | Out-Null
function Assert-Exit { if ($LASTEXITCODE -ne 0) { throw "Build command failed: $LASTEXITCODE" } }
Push-Location $root
try {
  & $pnpm build; Assert-Exit
  & $python scripts/package-runtime.py $archive; Assert-Exit
  & $python -m zipfile -e $archive $stage; Assert-Exit
  Push-Location $stage
  try {
    & $pnpm install --prod --frozen-lockfile --ignore-scripts --node-linker=hoisted; Assert-Exit
    & $python -m pip install --disable-pip-version-check --only-binary=:all: --no-deps --require-hashes --target apps/launcher/_vendor -r apps/launcher/requirements.txt; Assert-Exit
  } finally { Pop-Location }
  & $python scripts/stage-windows.py $stage $payload --node $node; Assert-Exit
  & $python scripts/windows-smoke.py $payload; Assert-Exit
  $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
  & $InnoCompiler "/DPayload=$payload" "/DBuildOutput=$release" "/DAppVersion=$version" "$root\scripts\windows\setup.iss"; Assert-Exit
  & $python -c "import hashlib,pathlib,sys; p=pathlib.Path(sys.argv[1]); files=sorted(p.glob('*.exe')); assert len(files)==1; (p/'SHA256SUMS.txt').write_text(''.join(hashlib.sha256(f.read_bytes()).hexdigest()+'  '+f.name+'\n' for f in files),encoding='ascii')" $release; Assert-Exit
} finally { Pop-Location }
Write-Output "Private Windows candidate: $release"
