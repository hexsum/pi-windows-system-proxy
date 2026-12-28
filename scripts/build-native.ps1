[CmdletBinding()]
param(
    [string]$OutputDirectory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$source = Join-Path $projectRoot 'native\ProxyWatch.cs'
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $OutputDirectory = Join-Path $projectRoot 'bin'
}
$output = Join-Path $OutputDirectory 'ProxyWatch.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw "Windows .NET Framework C# compiler not found: $compiler"
}
if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
    throw "Native helper source not found: $source"
}

New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null

# Use only the installed Framework compiler and its standard framework references.
# /noconfig prevents machine-local csc.rsp customizations from changing the build.
# The legacy compiler does not support /deterministic; repeated builds are
# supported, but PE timestamps/MVIDs are not guaranteed to be byte-identical.
$compilerArguments = @(
    '/nologo'
    '/noconfig'
    '/target:exe'
    '/platform:anycpu'
    '/optimize+'
    '/debug-'
    '/warn:4'
    '/warnaserror+'
    '/utf8output'
    ('/reference:' + (Join-Path (Split-Path -Parent $compiler) 'System.dll'))
    "/out:$output"
    $source
)

& $compiler @compilerArguments
if ($LASTEXITCODE -ne 0) {
    throw "ProxyWatch compilation failed (exit code $LASTEXITCODE)."
}

Write-Output "Built: $output"
