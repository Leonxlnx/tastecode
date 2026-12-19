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
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string[]]$Watch = @(),
  # Tests only: the time limit of one handle check, and a delay inside it that simulates a hang.
  [int]$CheckLimitMs = 3000,
  [int]$CheckDelayMs = 0
)

$ErrorActionPreference = 'Stop'
foreach ($module in 'Microsoft.PowerShell.Management', 'Microsoft.PowerShell.Utility') {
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

  // ---- Whether one process has this very file open: its handles, by file identity ----
  [StructLayout(LayoutKind.Sequential)]
  struct HANDLE_ENTRY { public IntPtr Object; public IntPtr UniqueProcessId; public IntPtr HandleValue; public uint GrantedAccess; public ushort CreatorBackTraceIndex; public ushort ObjectTypeIndex; public uint HandleAttributes; public uint Reserved; }
  [StructLayout(LayoutKind.Sequential)]
  struct BY_HANDLE_FILE_INFORMATION { public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written; public uint VolumeSerialNumber, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int infoClass, IntPtr info, int size, out int needed);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint options);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr file);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetFileInformationByHandle(IntPtr file, out BY_HANDLE_FILE_INFORMATION info);

  /** The file identity (volume serial, file index) behind a handle of this process, or null. */
  public static string Identity(IntPtr handle) {
    BY_HANDLE_FILE_INFORMATION info;
    if (!GetFileInformationByHandle(handle, out info)) return null;
    return info.VolumeSerialNumber.ToString("X8") + ":" + info.IndexHigh.ToString("X8") + info.IndexLow.ToString("X8");
  }

  /**
   * "found <checked>", "notfound <checked>", "refused <error>" or "error <what>": whether process pid
   * holds a handle to the file whose identity is given. Only handles of the File object type (the
   * type of this process's own handle `own` on the document) are duplicated, only disk files are
   * asked for their identity (never a name), and every duplicate is closed at once.
   */
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);

  public static string HasFileOpen(int pid, long startedMs, IntPtr own, string identity, int delayMs) {
    IntPtr process = OpenProcess(0x0040 /* PROCESS_DUP_HANDLE */ | 0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
    if (process == IntPtr.Zero) return "refused " + Marshal.GetLastWin32Error();
    IntPtr buffer = IntPtr.Zero;
    try {
      // The process this handle opened must be the one reported (same start time): a reused id is not.
      long creation, exit, kernel, user;
      if (!GetProcessTimes(process, out creation, out exit, out kernel, out user)) return "error times-" + Marshal.GetLastWin32Error();
      long openedMs = new DateTimeOffset(DateTime.FromFileTimeUtc(creation)).ToUnixTimeMilliseconds();
      if (Math.Abs(openedMs - startedMs) > 1) return "reused " + openedMs;
      if (delayMs > 0) Thread.Sleep(delayMs); // tests only: a check that hangs
      // Start at the size the last listing needed: each retry lists every handle on the system.
      int size = Math.Max(LastListSize, 1 << 20), needed, status;
      while (true) {
        buffer = Marshal.AllocHGlobal(size);
        status = NtQuerySystemInformation(64 /* SystemExtendedHandleInformation */, buffer, size, out needed);
        if (status != unchecked((int)0xC0000004)) break;
        Marshal.FreeHGlobal(buffer); buffer = IntPtr.Zero;
        size = Math.Max(size * 2, needed + (1 << 16));
        if (size > (1 << 28)) return "error too-many-handles";
      }
      if (status != 0) return "error status-" + status.ToString("X8");
      LastListSize = size;
      long count = Marshal.ReadIntPtr(buffer).ToInt64();
      int entrySize = Marshal.SizeOf(typeof(HANDLE_ENTRY));
      IntPtr first = new IntPtr(buffer.ToInt64() + 2 * IntPtr.Size);
      int self = System.Diagnostics.Process.GetCurrentProcess().Id;
      // Read only the two fields the filter needs from each entry (process id at +8, type index at
      // +26 on 64-bit); the whole entry is read only for the few that match.
      int pidOffset = IntPtr.Size, typeOffset = 3 * IntPtr.Size + 6, valueOffset = 2 * IntPtr.Size;
      // One copy of the table into managed memory, then plain array reads (no call per entry).
      byte[] all = new byte[checked((int)(count * entrySize))];
      Marshal.Copy(first, all, 0, all.Length);
      int fileType = -1;
      for (long i = 0; i < count; i++) {
        int at = (int)(i * entrySize);
        if (BitConverter.ToInt64(all, at + pidOffset) != self) continue;
        if (BitConverter.ToInt64(all, at + valueOffset) != own.ToInt64()) continue;
        fileType = BitConverter.ToUInt16(all, at + typeOffset);
        break;
      }
      if (fileType < 0) return "error no-own-handle";
      int checkedCount = 0;
      for (long i = 0; i < count; i++) {
        int at = (int)(i * entrySize);
        if (BitConverter.ToInt64(all, at + pidOffset) != pid) continue;
        if (BitConverter.ToUInt16(all, at + typeOffset) != fileType) continue;
        var entry = (HANDLE_ENTRY)Marshal.PtrToStructure(new IntPtr(first.ToInt64() + at), typeof(HANDLE_ENTRY));
        IntPtr dup;
        // Only what the identity read needs: FILE_READ_ATTRIBUTES.
        if (!DuplicateHandle(process, entry.HandleValue, GetCurrentProcess(), out dup, 0x0080, false, 0)) continue;
        try {
          if (GetFileType(dup) != 1 /* FILE_TYPE_DISK */) continue;
          checkedCount++;
          if (Identity(dup) == identity) return "found " + checkedCount;
        } finally { CloseHandle(dup); }
      }
      return "notfound " + checkedCount;
    } finally {
      if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
      CloseHandle(process);
    }
  }

  static int LastListSize;
  static readonly Dictionary<string, Thread> Checks = new Dictionary<string, Thread>();

  /**
   * HasFileOpen on a worker thread with a time limit: a stuck handle can never stop the hold's loop.
   * While the last check of a process still runs, no new one starts ("busy"): a check that hangs for
   * good leaves one thread behind, not one a second.
   */
  public static string HasFileOpenWithin(int pid, long startedMs, IntPtr own, string identity, int milliseconds, int delayMs) {
    string key = pid + "@" + startedMs;
    Thread last;
    if (Checks.TryGetValue(key, out last) && last.IsAlive) return "busy";
    string result = "error timeout";
    var thread = new Thread(() => { try { result = HasFileOpen(pid, startedMs, own, identity, delayMs); } catch (Exception e) { result = "error " + e.GetType().Name; } });
    thread.IsBackground = true;
    Checks[key] = thread;
    thread.Start();
    if (!thread.Join(milliseconds)) return "error timeout";
    return result;
  }
  // ---- The process table without WMI: a toolhelp snapshot plus start time and path per process ----
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PROCESSENTRY32W { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32W entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32W entry);
  public class ProcRow { public int ProcessId; public int ParentProcessId; public string Name; public DateTime CreationDate; public string ExecutablePath; }
  public static List<ProcRow> Processes() {
    var rows = new List<ProcRow>();
    IntPtr snapshot = CreateToolhelp32Snapshot(2 /* TH32CS_SNAPPROCESS */, 0);
    if (snapshot == new IntPtr(-1)) return rows;
    try {
      var entry = new PROCESSENTRY32W();
      entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
      for (bool more = Process32FirstW(snapshot, ref entry); more; more = Process32NextW(snapshot, ref entry)) {
        int pid = (int)entry.th32ProcessID;
        IntPtr process = OpenProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
        if (process == IntPtr.Zero) continue;
        try {
          long creation, exit, kernel, user;
          if (!GetProcessTimes(process, out creation, out exit, out kernel, out user)) continue;
          var name = new StringBuilder(1024);
          int size = name.Capacity;
          string image = QueryFullProcessImageNameW(process, 0, name, ref size) ? name.ToString() : "";
          rows.Add(new ProcRow { ProcessId = pid, ParentProcessId = (int)entry.th32ParentProcessID, Name = entry.szExeFile, CreationDate = DateTime.FromFileTimeUtc(creation).ToLocalTime(), ExecutablePath = image });
        } finally { CloseHandle(process); }
      }
    } finally { CloseHandle(snapshot); }
    return rows;
  }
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
      $proc = (Table)[$id]
      if (-not $proc -or $proc.CreationDate -gt $childStart) { break }
      $image = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$proc.ExecutablePath))
      $chain += "$id@$([DateTimeOffset]::new($proc.CreationDate).ToUnixTimeMilliseconds())@$image"
      $childStart = $proc.CreationDate
      $id = [int]$proc.ParentProcessId
    }
    if ($chain.Count -gt 0) { $chain -join ',' } else { '-' }
  }
  function Say([string]$text) { [Console]::Out.WriteLine($text); [Console]::Out.Flush() }
  function Table {
    if ($null -eq $script:table) {
      $script:table = @{}
      try { foreach ($p in [OfficeHold]::Processes()) { $script:table[$p.ProcessId] = $p } } catch { }
    }
    $script:table
  }

  $reported = @{}
  $running = @{}
  $lastRm = $null
  $nextScan = [DateTime]::UtcNow
  $openedAt = [DateTime]::UtcNow
  $identity = [OfficeHold]::Identity($file.SafeFileHandle.DangerousGetHandle())
  $until = [DateTime]::UtcNow.AddMinutes(15)
  while ([DateTime]::UtcNow -lt $until) {
    if ([OfficeHold]::Lines.TryTake([ref]$line, 500)) {
      if ($line -eq 'RELEASE') { exit 0 }
    } elseif ([OfficeHold]::Lines.IsCompleted) {
      exit 0
    }
    # The process table is read at most once per pass, and only when something needs it (a scan, a
    # new holder's ancestry): reading it costs real CPU on a laptop.
    $script:table = $null
    if ([DateTime]::UtcNow -lt $nextScan) { continue }
    $holders = [OfficeHold]::Holders($Path)
    # What the Restart Manager answered (0 nobody else, 234 someone, else an error), when it changes.
    $rm = "RM $([OfficeHold]::LastResult) $($holders.Count)"
    if ($rm -ne $lastRm) { Say $rm; $lastRm = $rm }
    foreach ($holder in $holders) {
      if ($reported.ContainsKey($holder.Key)) { continue }
      $reported[$holder.Key] = $true
      Say "HOLDER $($holder.Key) $(Chain $holder.Key) $($holder.Value)"
    }
    # Office Starter's programs run in App-V, where Windows did not report them as holders: report
    # every running one of the names the app asked for, once, with its ancestry, and then whether it
    # has THIS file open (its handles compared by file identity with the helper's own handle).
    if ([DateTime]::UtcNow -ge $nextScan) {
      # Every second for the first 30 s after the open, then every 2 s: a found handle is still
      # noticed within about 3 s (2 s between scans plus the check).
      $nextScan = [DateTime]::UtcNow.AddSeconds($(if (([DateTime]::UtcNow - $openedAt).TotalSeconds -lt 30) { 1 } else { 2 }))
      foreach ($name in $Watch) {
        $found = @((Table).Values | Where-Object { $_.Name -eq $name })
        foreach ($proc in $found) {
          $id = [int]$proc.ProcessId
          if ($id -eq $PID) { continue }
          # A process is its id AND its start time: a reused id is another process.
          $started = [DateTimeOffset]::new($proc.CreationDate).ToUnixTimeMilliseconds()
          $key = "$id@$started"
          if (-not $running.ContainsKey($key)) {
            $running[$key] = ''
            Say "RUNNING $id $(Chain $id) $($proc.ExecutablePath)"
          }
          if ($running[$key] -like 'found*') { continue }
          $answer = [OfficeHold]::HasFileOpenWithin($id, $started, $file.SafeFileHandle.DangerousGetHandle(), $identity, $CheckLimitMs, $CheckDelayMs)
          $kind = ($answer -split ' ')[0]
          if ($kind -ne (($running[$key] -split ' ')[0])) { Say "HANDLES $key $answer" }
          $running[$key] = $answer
        }
      }
    }
  }
  exit 0
} finally {
  if ($mark) { $mark.Dispose() }
  if ($file) { $file.Dispose() }
}
