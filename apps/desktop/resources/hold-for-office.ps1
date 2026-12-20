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
  [int]$CheckDelayMs = 0,
  # Tests only: behave as if listing one process's handles were refused (the system-wide fallback).
  [switch]$NoProcessListing,
  # Tests only: say CHECK before each handle check, and answer every check as refused.
  [switch]$TraceChecks,
  [switch]$RefuseChecks,
  # Tests only: every process table row names a parent one off the real one, as if each id had
  # been taken over by another process between the table and the process's own handle.
  [switch]$SkewSnapshotParents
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

  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, IntPtr info, int size, out int needed);
  public static bool NoProcessListing; // tests only: behave as if the per-process listing were refused
  public static bool SkewParents; // tests only: every table row's parent one off (SkewSnapshotParents)

  /** (handle value, object type index) of one process's handles, by ProcessHandleInformation; null if refused. */
  static List<KeyValuePair<long, uint>> ProcessHandles(IntPtr process) {
    if (NoProcessListing) return null;
    int size = 1 << 16;
    for (int attempt = 0; attempt < 8; attempt++) {
      IntPtr buffer = Marshal.AllocHGlobal(size);
      try {
        int needed;
        int status = NtQueryInformationProcess(process, 51 /* ProcessHandleInformation */, buffer, size, out needed);
        if (status == unchecked((int)0xC0000004) /* INFO_LENGTH_MISMATCH */) { size = Math.Max(size * 2, needed + 4096); continue; }
        if (status != 0) return null;
        long count = Marshal.ReadIntPtr(buffer).ToInt64();
        int entrySize = 3 * IntPtr.Size + 16;
        long first = buffer.ToInt64() + 2 * IntPtr.Size;
        var list = new List<KeyValuePair<long, uint>>((int)Math.Min(count, 1 << 20));
        byte[] all = new byte[checked((int)(count * entrySize))];
        Marshal.Copy(new IntPtr(first), all, 0, all.Length);
        for (int i = 0; i < count; i++) {
          int at = i * entrySize;
          list.Add(new KeyValuePair<long, uint>(BitConverter.ToInt64(all, at), BitConverter.ToUInt32(all, at + 3 * IntPtr.Size + 4)));
        }
        return list;
      } finally { Marshal.FreeHGlobal(buffer); }
    }
    return null;
  }

  static readonly object Gate = new object();
  static long OwnFileType = -1;
  static readonly Dictionary<string, HashSet<long>> Seen = new Dictionary<string, HashSet<long>>();
  static readonly Dictionary<string, DateTime> SeenSince = new Dictionary<string, DateTime>();

  /** The File object type index: the type of this process's own handle on the document. */
  static long FileTypeOf(IntPtr own) {
    lock (Gate) { if (OwnFileType >= 0) return OwnFileType; }
    var mine = ProcessHandles(GetCurrentProcess());
    if (mine != null) foreach (var h in mine) if (h.Key == own.ToInt64()) { lock (Gate) { OwnFileType = h.Value; } return h.Value; }
    return -1;
  }

  /** Copies one handle (only for the identity read), and whether it is THIS file. Closed at once. */
  static int CheckHandle(IntPtr process, IntPtr handle, string identity) {
    IntPtr dup;
    if (!DuplicateHandle(process, handle, GetCurrentProcess(), out dup, 0x0080 /* FILE_READ_ATTRIBUTES */, false, 0)) return 0;
    try {
      if (GetFileType(dup) != 1 /* FILE_TYPE_DISK */) return 0;
      return Identity(dup) == identity ? 2 : 1;
    } finally { CloseHandle(dup); }
  }

  public static string HasFileOpen(int pid, long startedMs, IntPtr own, string identity, int delayMs) {
    // PROCESS_QUERY_INFORMATION for the per-process listing; the system-wide fallback needs less.
    IntPtr process = OpenProcess(0x0040 /* PROCESS_DUP_HANDLE */ | 0x0400 /* QUERY_INFORMATION */, false, pid);
    bool full = process != IntPtr.Zero;
    if (!full) process = OpenProcess(0x0040 | 0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
    if (process == IntPtr.Zero) return "refused " + Marshal.GetLastWin32Error();
    try {
      // The process this handle opened must be the one reported (same start time): a reused id is not.
      long creation, exit, kernel, user;
      if (!GetProcessTimes(process, out creation, out exit, out kernel, out user)) return "error times-" + Marshal.GetLastWin32Error();
      long openedMs = new DateTimeOffset(DateTime.FromFileTimeUtc(creation)).ToUnixTimeMilliseconds();
      if (Math.Abs(openedMs - startedMs) > 1) return "reused " + openedMs;
      if (delayMs > 0) Thread.Sleep(delayMs); // tests only: a check that hangs
      long fileType = FileTypeOf(own);
      var handles = full && fileType >= 0 ? ProcessHandles(process) : null;
      if (handles != null) {
        // A handle already found to be another file is not copied again for 30 s (a closed value can
        // be reused for this file; then the find comes at the next full pass, never a false one).
        string key = pid + "@" + startedMs;
        HashSet<long> seen;
        lock (Gate) {
          HashSet<long> known;
          DateTime since;
          if (!Seen.TryGetValue(key, out known) || !SeenSince.TryGetValue(key, out since) || (DateTime.UtcNow - since).TotalSeconds >= 30) {
            known = new HashSet<long>(); Seen[key] = known; SeenSince[key] = DateTime.UtcNow;
          }
          // This thread works on its own copy; what it learns is handed back below.
          seen = new HashSet<long>(known);
        }
        int checkedCount = 0;
        foreach (var h in handles) {
          if (h.Value != fileType || seen.Contains(h.Key)) continue;
          int result = CheckHandle(process, new IntPtr(h.Key), identity);
          if (result == 1) { seen.Add(h.Key); lock (Gate) { HashSet<long> known; if (Seen.TryGetValue(key, out known)) known.Add(h.Key); } }
          if (result > 0) checkedCount++;
          if (result == 2) return "found " + checkedCount + " via process";
        }
        return "notfound " + checkedCount + " via process";
      }
      return SystemWide(process, pid, own, identity) + " via system";
    } finally {
      CloseHandle(process);
    }
  }

  /** The fallback: every handle on the system, filtered to pid (costly; only when the above is refused). */
  static string SystemWide(IntPtr process, int pid, IntPtr own, string identity) {
    IntPtr buffer = IntPtr.Zero;
    try {
      // Start at the size the last listing needed: each retry lists every handle on the system.
      int size, needed, status;
      lock (Gate) { size = Math.Max(LastListSize, 1 << 20); }
      while (true) {
        buffer = Marshal.AllocHGlobal(size);
        status = NtQuerySystemInformation(64 /* SystemExtendedHandleInformation */, buffer, size, out needed);
        if (status != unchecked((int)0xC0000004)) break;
        Marshal.FreeHGlobal(buffer); buffer = IntPtr.Zero;
        size = Math.Max(size * 2, needed + (1 << 16));
        if (size > (1 << 28)) return "error too-many-handles";
      }
      if (status != 0) return "error status-" + status.ToString("X8");
      lock (Gate) { LastListSize = size; }
      long count = Marshal.ReadIntPtr(buffer).ToInt64();
      int entrySize = Marshal.SizeOf(typeof(HANDLE_ENTRY));
      IntPtr first = new IntPtr(buffer.ToInt64() + 2 * IntPtr.Size);
      int self = System.Diagnostics.Process.GetCurrentProcess().Id;
      int pidOffset = IntPtr.Size, typeOffset = 3 * IntPtr.Size + 6, valueOffset = 2 * IntPtr.Size;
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
        int result = CheckHandle(process, new IntPtr(BitConverter.ToInt64(all, at + valueOffset)), identity);
        if (result > 0) checkedCount++;
        if (result == 2) return "found " + checkedCount;
      }
      return "notfound " + checkedCount;
    } finally {
      if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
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
  // ---- The process table without WMI: the system process list plus start time and path per process ----
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_BASIC_INFORMATION { public IntPtr ExitStatus; public IntPtr PebBaseAddress; public IntPtr AffinityMask; public IntPtr BasePriority; public IntPtr UniqueProcessId; public IntPtr InheritedFromUniqueProcessId; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, out PROCESS_BASIC_INFORMATION info, int size, out int needed);
  public class ProcRow {
    public int ProcessId; public int ParentProcessId; public string Name; public DateTime CreationDate; public string ExecutablePath;
    bool filled, ok;
    /** Reads the start time and program path (once): only for the few processes that are needed. */
    public bool Fill() {
      if (filled) return ok;
      filled = true;
      IntPtr process = OpenProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, ProcessId);
      if (process == IntPtr.Zero) return false;
      try {
        long creation, exit, kernel, user;
        if (!GetProcessTimes(process, out creation, out exit, out kernel, out user)) return false;
        var name = new StringBuilder(1024);
        int size = name.Capacity;
        ExecutablePath = QueryFullProcessImageNameW(process, 0, name, ref size) ? name.ToString() : "";
        CreationDate = DateTime.FromFileTimeUtc(creation).ToLocalTime();
        // One process described by one handle: its parent and its file name read from the handle
        // just opened; if they differ from the snapshot, the id was taken over meanwhile.
        PROCESS_BASIC_INFORMATION basic;
        int got;
        if (NtQueryInformationProcess(process, 0 /* ProcessBasicInformation */, out basic, Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION)), out got) != 0) return false;
        if (basic.InheritedFromUniqueProcessId.ToInt64() != ParentProcessId) return false;
        if (!string.Equals(System.IO.Path.GetFileName(ExecutablePath), Name, StringComparison.OrdinalIgnoreCase)) return false;
        ok = true;
        return true;
      } finally { CloseHandle(process); }
    }
  }
  static Dictionary<int, ProcRow> Snapshot = new Dictionary<int, ProcRow>();
  /** Takes a new snapshot of the process table (see Processes). */
  public static void Refresh() {
    var map = new Dictionary<int, ProcRow>();
    foreach (var row in Processes()) map[row.ProcessId] = row;
    Snapshot = map;
  }
  public static ProcRow Row(int pid) { ProcRow row; return Snapshot.TryGetValue(pid, out row) ? row : null; }
  public static List<ProcRow> Named(string name) {
    var found = new List<ProcRow>();
    foreach (var row in Snapshot.Values) if (string.Equals(row.Name, name, StringComparison.OrdinalIgnoreCase)) found.Add(row);
    return found;
  }
  /** Every process's id, parent and file name (one system call); start time and path on Fill(). */
  public static List<ProcRow> Processes() {
    // SystemProcessInformation read straight into a buffer kept between passes: toolhelp reads the
    // same list, then copies it once more and marshals every entry (about 30 ms of processor time
    // per pass with 800 processes, against about 19 ms this way).
    var rows = new List<ProcRow>();
    int needed, status;
    {
      while (true) {
        if (TableBuffer == IntPtr.Zero) { TableSize = Math.Max(TableSize, 1 << 19); TableBuffer = Marshal.AllocHGlobal(TableSize); }
        status = NtQuerySystemInformation(5 /* SystemProcessInformation */, TableBuffer, TableSize, out needed);
        if (status != unchecked((int)0xC0000004) /* INFO_LENGTH_MISMATCH */) break;
        Marshal.FreeHGlobal(TableBuffer); TableBuffer = IntPtr.Zero;
        TableSize = Math.Max(TableSize * 2, needed + (1 << 16));
        if (TableSize > (1 << 28)) return rows;
      }
      if (status != 0) return rows;
      // SYSTEM_PROCESS_INFORMATION: ImageName (UNICODE_STRING) at 0x38, then BasePriority, the
      // process id and its parent's id, pointer-aligned.
      bool wide = IntPtr.Size == 8;
      int nameBuffer = wide ? 0x40 : 0x3C, idAt = wide ? 0x50 : 0x44, parentAt = wide ? 0x58 : 0x48;
      long at = TableBuffer.ToInt64();
      while (true) {
        int next = Marshal.ReadInt32(new IntPtr(at));
        int length = (ushort)Marshal.ReadInt16(new IntPtr(at + 0x38));
        IntPtr name = Marshal.ReadIntPtr(new IntPtr(at + nameBuffer));
        rows.Add(new ProcRow {
          ProcessId = (int)Marshal.ReadIntPtr(new IntPtr(at + idAt)).ToInt64(),
          ParentProcessId = (int)Marshal.ReadIntPtr(new IntPtr(at + parentAt)).ToInt64() + (SkewParents ? 1 : 0),
          Name = name == IntPtr.Zero || length == 0 ? "" : Marshal.PtrToStringUni(name, length / 2),
        });
        if (next == 0) break;
        at += next;
      }
    }
    return rows;
  }
  static IntPtr TableBuffer = IntPtr.Zero;
  static int TableSize;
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
      Table; $proc = [OfficeHold]::Row($id)
      if (-not $proc -or -not $proc.Fill() -or $proc.CreationDate -gt $childStart) { break }
      $image = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$proc.ExecutablePath))
      $chain += "$id@$([DateTimeOffset]::new($proc.CreationDate).ToUnixTimeMilliseconds())@$image"
      $childStart = $proc.CreationDate
      $id = [int]$proc.ParentProcessId
    }
    if ($chain.Count -gt 0) { $chain -join ',' } else { '-' }
  }
  function Say([string]$text) { [Console]::Out.WriteLine($text); [Console]::Out.Flush() }
  function Table {
    if (-not $script:fresh) { [OfficeHold]::Refresh(); $script:fresh = $true }
  }

  $reported = @{}
  $running = @{}
  $nextCheck = @{}
  $nextRm = [DateTime]::UtcNow
  # Whether a watched program that runs now could not be judged by its handles at the last scan.
  $unsure = $false
  $firstCheck = @{}
  if ($NoProcessListing) { [OfficeHold]::NoProcessListing = $true }
  if ($SkewSnapshotParents) { [OfficeHold]::SkewParents = $true }
  $lastRm = $null
  $nextScan = [DateTime]::UtcNow
  $openedAt = [DateTime]::UtcNow
  $nextSafetyRm = $openedAt.AddSeconds(60)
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
    $script:fresh = $false
    if ([DateTime]::UtcNow -lt $nextScan) { continue }
    # The Restart Manager lists every handle on the system, about a quarter second of processor time
    # per call: at once, then every 5 s in the first 10 s and every 20 s after. Every program the app
    # can accept as Office has one of the watched names (office-launcher.ts), and the handle check
    # below reads those programs' handles directly: with a watch list it runs only while a watched
    # program that runs could not be judged by its handles (refused, an error, busy), and once a
    # minute as a second way. Without a watch list it is the only way and keeps its beat.
    $holders = @()
    $now = [DateTime]::UtcNow
    if ($now -ge $nextRm -and ($Watch.Count -eq 0 -or $unsure -or $now -ge $nextSafetyRm)) {
      $nextRm = $now.AddSeconds($(if (($now - $openedAt).TotalSeconds -lt 10) { 5 } else { 20 }))
      $nextSafetyRm = $now.AddSeconds(60)
      $holders = [OfficeHold]::Holders($Path)
    }
    # What the Restart Manager answered (0 nobody else, 234 someone, else an error), when it changes.
    $rm = "RM $([OfficeHold]::LastResult) $(@($holders).Count)"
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
      # Every 2 s for the first 30 s after the open, then every 3 s: a found handle is noticed within
      # about 3 s.
      $nextScan = [DateTime]::UtcNow.AddSeconds($(if (([DateTime]::UtcNow - $openedAt).TotalSeconds -lt 30) { 2 } else { 3 }))
      $current = @()
      foreach ($name in $Watch) {
        Table; $found = @([OfficeHold]::Named($name))
        foreach ($proc in $found) {
          $id = [int]$proc.ProcessId
          if ($id -eq $PID -or -not $proc.Fill()) { continue }
          # A process is its id AND its start time: a reused id is another process.
          $started = [DateTimeOffset]::new($proc.CreationDate).ToUnixTimeMilliseconds()
          $key = "$id@$started"
          $current += $key
          if (-not $running.ContainsKey($key)) {
            $running[$key] = ''
            Say "RUNNING $id $(Chain $id) $($proc.ExecutablePath)"
          }
          if ($running[$key] -like 'found*') { continue }
          # Back off where nothing changes quickly: 10 s after a refusal, 3 s after 30 s without a find.
          $now = [DateTime]::UtcNow
          if ($nextCheck.ContainsKey($key) -and $now -lt $nextCheck[$key]) { continue }
          if (-not $firstCheck.ContainsKey($key)) { $firstCheck[$key] = $now }
          if ($TraceChecks) { Say "CHECK $key $([int]([DateTime]::UtcNow - $openedAt).TotalMilliseconds)" }
          $answer = if ($RefuseChecks) { 'refused 5' } else { [OfficeHold]::HasFileOpenWithin($id, $started, $file.SafeFileHandle.DangerousGetHandle(), $identity, $CheckLimitMs, $CheckDelayMs) }
          $kind = ($answer -split ' ')[0]
          if ($kind -ne (($running[$key] -split ' ')[0])) { Say "HANDLES $key $answer" }
          $running[$key] = $answer
          $nextCheck[$key] = if ($kind -eq 'refused') { $now.AddSeconds(10) } elseif (($now - $firstCheck[$key]).TotalSeconds -ge 30) { $now.AddSeconds(3) } else { $now }
        }
      }
      # A refusal, an error or a check still running: the Restart Manager keeps its beat meanwhile.
      $unsure = @($current | Where-Object { $running[$_] -notmatch '^(found|notfound)\b' }).Count -gt 0
    }
  }
  exit 0
} finally {
  if ($mark) { $mark.Dispose() }
  if ($file) { $file.Dispose() }
}
