# Verify one ZIP against the already verified program. Input names and bytes are data.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$encoding = [Text.UTF8Encoding]::new($false, $true)
$stdin = [IO.StreamReader]::new([Console]::OpenStandardInput(), $encoding)
try { $plan = ConvertFrom-Json -InputObject $stdin.ReadToEnd() } finally { $stdin.Dispose() }

$prefix = $env:ELYSIA_ZIP_ROOT + '/'
$expected = [Collections.Generic.Dictionary[string, object]]::new([StringComparer]::Ordinal)
foreach ($file in $plan.files) { $expected.Add($file.path, $file) }
$directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach ($dir in $plan.directories) { $null = $directories.Add([string]$dir) }
$seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$share = [IO.FileShare]::Read -bor [IO.FileShare]::Delete
$stream = [IO.File]::Open($env:ELYSIA_ZIP_FILE, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
try {
  $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read, $true)
  try {
    if ($zip.Entries.Count -ne $expected.Count + $directories.Count) { throw 'Unexpected ZIP entry count' }
    $buffer = [byte[]]::new(262144)
    $empty = [byte[]]::new(0)
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
      foreach ($entry in $zip.Entries) {
        if (-not $entry.FullName.StartsWith($prefix, [StringComparison]::Ordinal)) { throw 'ZIP root mismatch' }
        $relative = $entry.FullName.Substring($prefix.Length)
        $isDirectory = $entry.FullName.EndsWith('/', [StringComparison]::Ordinal)
        if ($isDirectory -and $relative.Length -gt 0) { $relative = $relative.Substring(0, $relative.Length - 1) }
        if (-not $seen.Add($relative)) { throw ('Repeated ZIP entry: ' + $relative) }
        $kind = ($entry.ExternalAttributes -shr 16) -band 0xF000
        if (($entry.ExternalAttributes -band 0x400) -ne 0) { throw ('ZIP reparse point: ' + $relative) }
        if ($isDirectory) {
          if (-not $directories.Contains($relative) -or $entry.Length -ne 0 -or ($kind -ne 0 -and $kind -ne 0x4000)) {
            throw ('Unexpected ZIP directory: ' + $relative)
          }
          continue
        }
        if (-not $expected.ContainsKey($relative) -or ($kind -ne 0 -and $kind -ne 0x8000)) {
          throw ('Unexpected ZIP file: ' + $relative)
        }
        $file = $expected[$relative]
        if ($entry.Length -ne $file.bytes) { throw ('ZIP length mismatch: ' + $relative) }
        $inputStream = $entry.Open()
        try {
          $hash.Initialize()
          [long]$count = 0
          while (($length = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $count += $length
            if ($count -gt $file.bytes) { throw ('Oversized ZIP entry: ' + $relative) }
            $null = $hash.TransformBlock($buffer, 0, $length, $buffer, 0)
          }
          $null = $hash.TransformFinalBlock($empty, 0, 0)
          $actual = [BitConverter]::ToString($hash.Hash).Replace('-', '').ToLowerInvariant()
          if ($count -ne $file.bytes -or $actual -cne $file.sha256) { throw ('ZIP contents mismatch: ' + $relative) }
        } finally { $inputStream.Dispose() }
      }
    } finally { $hash.Dispose() }
  } finally { $zip.Dispose() }
} finally { $stream.Dispose() }
