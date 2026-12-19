# Write only the verified tree. Keep Unicode entry names out of the system code page.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$encoding = [Text.UTF8Encoding]::new($false, $true)
$stdin = [IO.StreamReader]::new([Console]::OpenStandardInput(), $encoding)
try { $plan = ConvertFrom-Json -InputObject $stdin.ReadToEnd() } finally { $stdin.Dispose() }

$name = $env:ELYSIA_ZIP_ROOT
$path = $env:ELYSIA_ZIP_FILE
if (-not $name -or [IO.Path]::GetFileName($path) -cne ($name + '.zip')) { throw 'Unexpected ZIP root' }
$source = [IO.Path]::Combine([IO.Path]::GetDirectoryName($path), $name)
$prefix = $name + '/'

function Get-ArchiveSource([string]$relative, [bool]$directory) {
  if ($relative -match '(^|/)\.{1,2}(/|$)|[\\:]|^/|//|/$') { throw 'Invalid archive member path' }
  $filePath = [IO.Path]::Combine($source, $relative.Replace('/', '\'))
  $attributes = [IO.File]::GetAttributes($filePath)
  if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or
      ([bool]($attributes -band [IO.FileAttributes]::Directory) -ne $directory)) {
    throw ('Unexpected archive source: ' + $relative)
  }
  return $filePath
}

$stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
  # Windows PowerShell checks the shared UTF8 encoding instance when setting the ZIP language flag.
  $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true, [Text.Encoding]::UTF8)
  try {
    foreach ($dir in $plan.directories) {
      $null = Get-ArchiveSource $dir $true
      $entryName = if ($dir.Length) { $prefix + $dir + '/' } else { $prefix }
      $entry = $zip.CreateEntry($entryName)
      $entry.ExternalAttributes = [int][IO.FileAttributes]::Directory
    }
    foreach ($file in $plan.files) {
      $member = Get-ArchiveSource $file.path $false
      $inputStream = [IO.File]::OpenRead($member)
      try {
        $entry = $zip.CreateEntry($prefix + $file.path, [IO.Compression.CompressionLevel]::Optimal)
        $outputStream = $entry.Open()
        try { $inputStream.CopyTo($outputStream, 262144) } finally { $outputStream.Dispose() }
      } finally { $inputStream.Dispose() }
    }
  } finally { $zip.Dispose() }
} finally { $stream.Dispose() }
