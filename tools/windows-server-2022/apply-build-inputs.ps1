param(
    [string[]] $BuildToolDirectories = @(
        (Join-Path $env:USERPROFILE 'Desktop\Code\PVE学校\tools'),
        (Join-Path $env:USERPROFILE 'Desktop\Code\PVE物理机\tools')
    )
)

$ErrorActionPreference = 'Stop'
$BuildToolDirectories = $BuildToolDirectories | Select-Object -Unique
$buildInputs = @('Autounattend.xml', 'win2022-setup.ps1', 'build-media.sh')
$sourceFiles = @($buildInputs | ForEach-Object { Join-Path $PSScriptRoot $_ })

if ($BuildToolDirectories.Count -lt 1 -or @($sourceFiles | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) }).Count) {
    throw 'Windows Server 2022 build inputs are missing.'
}

foreach ($directory in $BuildToolDirectories) {
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
        throw "Windows template build directory does not exist: $directory"
    }
}

foreach ($directory in $BuildToolDirectories) {
    foreach ($fileName in $buildInputs) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $fileName) -Destination $directory -Force
    }
}
