# Holds an Office document still while Office opens it (apps/desktop/src/office-hold.ts).
#
# A file cannot be deleted, renamed, moved or replaced by a rename while a handle to it is open
# without delete sharing, and its folder cannot be renamed either. A stream cannot be rewritten
# or removed while a handle to it is open without write and delete sharing. So this script opens
#   A: the file itself, read access, sharing read and write but not delete;
#   B: its Zone.Identifier stream, read access, sharing read only;
# says HELD, and keeps both until the app says OPENED and an Office window shows the document's
# name (plus two seconds), at most 45 seconds after OPENED. It lets go at once when its input
# closes (the app quit or gave up), and Windows closes both handles if the process is killed.
param([Parameter(Mandatory = $true)][string]$Path)

$ErrorActionPreference = 'Stop'
# From Windows PowerShell's own folder: a PSModulePath inherited from PowerShell 7 hides them.
foreach ($module in 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility') {
  try { Import-Module (Join-Path $PSHOME "Modules\$module\$module.psd1") } catch { }
}
$file = $null
$mark = $null
try {
  # \\?\ keeps .NET from refusing the stream's colon; the path is absolute (the app checked it).
  $long = if ($Path.StartsWith('\\?\')) { $Path } else { '\\?\' + $Path }
  $file = [System.IO.FileStream]::new($long, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
  $mark = [System.IO.FileStream]::new($long + ':Zone.Identifier', [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
} catch {
  [Console]::Out.WriteLine('FAILED')
  if ($mark) { $mark.Dispose() }
  if ($file) { $file.Dispose() }
  exit 1
}

try {
  [Console]::Out.WriteLine('HELD')
  [Console]::Out.Flush()
  $line = [Console]::In.ReadLine()
  if ($line -ne 'OPENED') { exit 0 }

  $input_ = [Console]::In.ReadLineAsync()
  $name = [System.IO.Path]::GetFileNameWithoutExtension($Path)
  $until = [DateTime]::UtcNow.AddSeconds(45)
  while ([DateTime]::UtcNow -lt $until) {
    # The app is gone: let go.
    if ($input_.IsCompleted -and $null -eq $input_.Result) { exit 0 }
    $shown = Get-Process -Name WINWORD, EXCEL, POWERPNT -ErrorAction SilentlyContinue |
      Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
    if ($shown) {
      Start-Sleep -Seconds 2
      exit 0
    }
    Start-Sleep -Milliseconds 250
  }
  exit 0
} finally {
  if ($mark) { $mark.Dispose() }
  if ($file) { $file.Dispose() }
}
