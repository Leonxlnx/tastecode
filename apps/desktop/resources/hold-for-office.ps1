# Holds an Office document still while Office opens it (apps/desktop/src/office-hold.ts).
#
# A file cannot be deleted, renamed, moved or replaced by a rename while a handle to it is open
# without delete sharing, and its folder cannot be renamed either. A stream cannot be rewritten
# or removed while a handle to it is open without write and delete sharing. So this script opens
#   A: the file itself, read access, sharing read and write but not delete;
#   B: its Zone.Identifier stream, read access, sharing read only;
# and says HELD. After the app says OPENED it reports every other process that has the file open
# (Windows' Restart Manager), once each, as `HOLDER <pid> <pid@start,parent@start,...> <program path>`. The app checks the
# program (office-launcher.ts) and says RELEASE once Office's own program holds the document: it
# was read with the mark in place. It lets go at once when its input closes (the app quit or
# gave up), after fifteen minutes at the latest, and Windows closes both handles if it is killed.
param([Parameter(Mandatory = $true)][string]$Path, [string[]]$Watch = @())

$ErrorActionPreference = 'Stop'
foreach ($module in 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility', 'CimCmdlets') {
  try { Import-Module (Join-Path $PSHOME "Modules\$module\$module.psd1") } catch { }
}

Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class OfficeHold {
  // Lines from the app, read on a thread of their own so the wait below never blocks on input.
  public static readonly BlockingCollection<string> Lines = new BlockingCollection<string>();
  public static void StartReading() {
    var thread = new Thread(() => {
      try {
        string line;
        while ((line = Console.In.ReadLine()) != null) Lines.Add(line.Trim());
      } catch { }
      Lines.CompleteAdding();
    });
    thread.IsBackground = true;
    thread.Start();
  }

  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType; public uint AppStatus; public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint nFiles, string[] files, uint nApps, IntPtr apps, uint nServices, string[] services);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder name, ref int size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  /** The processes that have the file open, but this one: pid and program path. */
  public static int LastResult = -1;
  public static List<KeyValuePair<int, string>> Holders(string file) {
    var found = new List<KeyValuePair<int, string>>();
    uint session;
    LastResult = RmStartSession(out session, 0, new StringBuilder(64));
    if (LastResult != 0) return found;
    try {
      LastResult = RmRegisterResources(session, 1, new[] { file }, 0, IntPtr.Zero, 0, null);
      if (LastResult != 0) return found;
      uint needed = 0, count = 0, reasons = 0;
      int result = RmGetList(session, out needed, ref count, null, ref reasons);
      LastResult = result;
      if (result != 234 || needed == 0) return found; // ERROR_MORE_DATA: someone holds it
      var info = new RM_PROCESS_INFO[needed];
      count = needed;
      if (RmGetList(session, out needed, ref count, info, ref reasons) != 0) return found;
      int own = System.Diagnostics.Process.GetCurrentProcess().Id;
      for (int i = 0; i < count; i++) {
        int pid = info[i].Process.dwProcessId;
        if (pid == own) continue;
        IntPtr process = OpenProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
        if (process == IntPtr.Zero) continue;
        try {
          var name = new StringBuilder(1024);
          int size = name.Capacity;
          if (QueryFullProcessImageNameW(process, 0, name, ref size)) found.Add(new KeyValuePair<int, string>(pid, name.ToString()));
        } finally { CloseHandle(process); }
      }
    } finally { RmEndSession(session); }
    return found;
  }
}
'@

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
  [OfficeHold]::StartReading()
  [Console]::Out.WriteLine('HELD')
  [Console]::Out.Flush()
  $line = $null
  # Blocks until the app says something or goes away (its input closes).
  if (-not [OfficeHold]::Lines.TryTake([ref]$line, -1) -or $line -ne 'OPENED') { exit 0 }

  function Chain([int]$start) {
    # The process and its ancestors as pid@start@image (ms since 1970; the program path in base64),
    # each parent started before its child (a reused parent id ends the chain), at most eight steps.
    $chain = @()
    $id = $start
    $childStart = [DateTime]::MaxValue
    for ($step = 0; $step -lt 8 -and $id -gt 0; $step++) {
      $proc = $null
      try { $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$id" } catch { }
      if (-not $proc -or $proc.CreationDate -gt $childStart) { break }
      $image = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$proc.ExecutablePath))
      $chain += "$id@$([DateTimeOffset]::new($proc.CreationDate).ToUnixTimeMilliseconds())@$image"
      $childStart = $proc.CreationDate
      $id = [int]$proc.ParentProcessId
    }
    if ($chain.Count -gt 0) { $chain -join ',' } else { '-' }
  }
  function Say([string]$text) { [Console]::Out.WriteLine($text); [Console]::Out.Flush() }

  $reported = @{}
  $running = @{}
  $lastRm = $null
  $until = [DateTime]::UtcNow.AddMinutes(15)
  while ([DateTime]::UtcNow -lt $until) {
    if ([OfficeHold]::Lines.TryTake([ref]$line, 500)) {
      if ($line -eq 'RELEASE') { exit 0 }
    } elseif ([OfficeHold]::Lines.IsCompleted) {
      exit 0
    }
    $holders = [OfficeHold]::Holders($Path)
    # What the Restart Manager answered (0 nobody else, 234 someone, else an error), when it changes.
    $rm = "RM $([OfficeHold]::LastResult) $($holders.Count)"
    if ($rm -ne $lastRm) { Say $rm; $lastRm = $rm }
    foreach ($holder in $holders) {
      if ($reported.ContainsKey($holder.Key)) { continue }
      $reported[$holder.Key] = $true
      Say "HOLDER $($holder.Key) $(Chain $holder.Key) $($holder.Value)"
    }
    # Office Starter's programs run in App-V, where Windows may not report them as holders: report
    # every running one of the names the app asked for, once, with its ancestry.
    foreach ($name in $Watch) {
      $found = @()
      try { $found = @(Get-CimInstance Win32_Process -Filter "Name='$($name.Replace("'", ''))'") } catch { }
      foreach ($proc in $found) {
        $id = [int]$proc.ProcessId
        if ($running.ContainsKey($id)) { continue }
        $running[$id] = $true
        Say "RUNNING $id $(Chain $id) $($proc.ExecutablePath)"
      }
    }
  }
  exit 0
} finally {
  if ($mark) { $mark.Dispose() }
  if ($file) { $file.Dispose() }
}
