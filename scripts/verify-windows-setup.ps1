[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][string]$Version,
    [switch]$Unsigned
)

$ErrorActionPreference = 'Stop'
$expectedName = 'Babelforge-Setup-Windows-x64.exe'
$files = @(Get-ChildItem -LiteralPath $Directory -Filter '*.exe' -File -Force -Recurse)
if ($files.Count -ne 1 -or $files[0].Name -cne $expectedName -or
    $files[0].DirectoryName -ne (Get-Item -LiteralPath $Directory).FullName -or $files[0].LinkType) {
    throw "Expected exactly one top-level $expectedName."
}

$installer = $files[0]
$info = $installer.VersionInfo
if ($info.ProductName -cne 'Babelforge' -or $info.ProductVersion -cne $Version) {
    throw "Unexpected installer metadata: $($info.ProductName) $($info.ProductVersion). Expected Babelforge $Version."
}

$signature = Get-AuthenticodeSignature -LiteralPath $installer.FullName
if ($Unsigned) {
    if ($signature.Status -ne 'NotSigned') { throw "Expected unsigned build input, got $($signature.Status)." }
} else {
    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') {
        throw "Invalid installer signature: $($signature.Status)."
    }
    $publisher = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
    if ($publisher -cne 'SignPath Foundation' -or -not $signature.TimeStamperCertificate) {
        throw "Expected a timestamped SignPath Foundation signature, got $publisher."
    }
}

$hash = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $expectedName" | Set-Content -LiteralPath (Join-Path $Directory 'SHA256SUMS.txt') -Encoding ascii
Write-Host "Verified Babelforge $Version ($($signature.Status)), SHA-256 $hash"
