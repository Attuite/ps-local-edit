param([Parameter(Mandatory)][string]$Package, [string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$packagePath = (Resolve-Path -LiteralPath $Package).Path
$archive = [System.IO.Compression.ZipFile]::OpenRead($packagePath)
try {
    $reader = [System.IO.StreamReader]::new($archive.GetEntry('manifest.json').Open())
    try { $manifest = $reader.ReadToEnd() | ConvertFrom-Json }
    finally { $reader.Dispose() }
} finally { $archive.Dispose() }

$version = $manifest.version
if ($manifest.id -ne 'com.local.lk888.psedit' -or $manifest.host.app -ne 'PS' -or $version -notmatch '^\d{1,5}\.\d{1,5}\.\d{1,5}$') {
    throw 'Expected a packaged release of 局部改图 for Photoshop.'
}

$project = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (!$OutputDirectory) { $OutputDirectory = Join-Path $project ".tools\releases\$version" }
$null = New-Item -ItemType Directory -Path $OutputDirectory -Force
$fileName = 'ps-local-edit-setup.exe'
$output = Join-Path $OutputDirectory $fileName
if (Test-Path -LiteralPath $output) { throw "An installer already exists at $output." }
$build = Join-Path $project ".tools\windows-installer\build\$version"
$null = New-Item -ItemType Directory -Path $build -Force
$stagedExe = Join-Path $build $fileName
$buildInfo = Join-Path $build 'BuildInfo.cs'
$packageHash = (Get-FileHash -LiteralPath $packagePath).Hash
@"
using System.Reflection;
[assembly: AssemblyFileVersion("$version.0")]
[assembly: AssemblyVersion("$version.0")]
internal static class BuildInfo
{
    internal const string PluginVersion = "$version";
    internal const string PackageSha256 = "$packageHash";
}
"@ | Set-Content -LiteralPath $buildInfo -Encoding utf8

$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $framework 'csc.exe'
$references = @('System.Windows.Forms.dll', 'System.Web.Extensions.dll', 'System.IO.Compression.dll') |
    ForEach-Object { '/reference:' + (Join-Path $framework $_) }
& $csc /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 /warnaserror+ "/out:$stagedExe" "/resource:$packagePath,Plugin.ccx" @references (Join-Path $PSScriptRoot 'Install.cs') $buildInfo
if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }

# Reading the resource does not execute the installer.
$assembly = [System.Reflection.Assembly]::LoadFile($stagedExe)
$resource = $assembly.GetManifestResourceStream('Plugin.ccx')
try {
    if ($assembly.GetName().Version.ToString() -ne "$version.0" -or (Get-FileHash -InputStream $resource).Hash -ne $packageHash) {
        throw 'The executable version or embedded CCX does not match the input package.'
    }
} finally { $resource.Dispose() }

Copy-Item -LiteralPath $stagedExe -Destination $output
Get-Item -LiteralPath $output | Select-Object FullName,Length
