import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Socket } from 'node:net'
import path from 'node:path'
import { HIDDEN_CONSOLE } from '@harness/proc/own-environment'
import { startWindowsScript, writeWindowsScript } from './windows-script.js'

/**
 * Keeps the console windows of agents out of sight on Windows.
 *
 * The app starts every agent with a console that has no window, and what the agent starts shares
 * it. A program that detaches itself has none, so the next console program behind it opens a
 * black window in front of the person's work; `start` and CREATE_NEW_CONSOLE ask for one outright.
 * None of these starts is the app's own, so it cannot put a flag on them.
 *
 * A helper therefore hears of each new window of this desktop. Windows says so when a console
 * window exists but is not shown yet: the helper makes it transparent then, and hides it once it
 * is shown. It only touches the window of a program with `HIDDEN_CONSOLE` in its environment, which
 * the app gives all it starts without a window, and never one that was opened from a window on
 * the screen, such as an editor an agent started. Windows programs are not looked at. That a
 * window is the person's is found out while it is new and stays so, also when the editor is
 * closed; a console that is older than the helper is left as it is for the same reason.
 *
 * Such a window takes the front as it opens, and with it what the person types. Windows gives the
 * front back only once the window is hidden, and not at all when a program puts its hidden
 * console in front. The helper itself may not give it, so the window that had it takes it again.
 *
 * Where Windows Terminal stands in for the console, its window is not the program's. The helper
 * hides it once every program in it is such a one, so never one with a tab of the person's.
 *
 * It is a Windows PowerShell script like the other helpers (computer-use/windows-helper.ts says
 * why). It sleeps until Windows calls it, and ends with the server.
 */
const CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class HiddenConsoles {
  const string Name = "${HIDDEN_CONSOLE}=";
  const string Classic = "ConsoleWindowClass";
  const string Terminal = "CASCADIA_HOSTING_WINDOW_CLASS";
  // One for each program in a terminal. Nobody sees it, whatever Windows says of it.
  const string Tab = "PseudoConsoleWindow";
  const uint Front = 3, Created = 0x8000, Shown = 0x8002;

  delegate void Event(IntPtr hook, uint what, IntPtr window, int part, int child, uint thread, uint time);
  delegate bool Visit(IntPtr window, IntPtr unused);
  [StructLayout(LayoutKind.Sequential)]
  struct Message { public IntPtr Window; public uint Kind; public IntPtr W, L; public uint Time; public int X, Y; }
  [StructLayout(LayoutKind.Sequential)]
  struct Basics { public IntPtr Exit, Peb, Affinity, Priority, Id, Parent; }

  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint from, uint to, IntPtr module, Event call, uint process, uint thread, uint flags);
  [DllImport("user32.dll")] static extern int GetMessageW(out Message message, IntPtr window, uint from, uint to);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref Message message);
  [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr window, IntPtr id, uint ms, IntPtr call);
  [DllImport("user32.dll")] static extern bool KillTimer(IntPtr window, IntPtr id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr unused);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int how);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeoutW(IntPtr window, uint message, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);
  [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr window, uint key, byte alpha, uint flags);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long created, out long ended, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr process, IntPtr at, byte[] into, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll")] static extern bool SetProcessWorkingSetSize(IntPtr process, IntPtr smallest, IntPtr largest);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, out Basics into, int size, out int length);

  static int server;
  // Console windows and tabs found to be an agent's or the person's.
  static Dictionary<IntPtr, bool> agents = new Dictionary<IntPtr, bool>();

  static string ClassOf(IntPtr window) {
    StringBuilder text = new StringBuilder(64);
    GetClassNameW(window, text, text.Capacity);
    return text.ToString();
  }

  static int ProcessOf(IntPtr window) {
    int id;
    GetWindowThreadProcessId(window, out id);
    return id;
  }

  static byte[] Read(IntPtr process, IntPtr at, int size) {
    byte[] bytes = new byte[size];
    IntPtr read;
    return ReadProcessMemory(process, at, bytes, (IntPtr)size, out read) ? bytes : new byte[size];
  }

  /// What the environment a program was started with says: '1', '0', or nothing.
  static char Mark(IntPtr process, IntPtr peb) {
    IntPtr parameters = (IntPtr)BitConverter.ToInt64(Read(process, peb + 0x20, 8), 0);
    IntPtr environment = (IntPtr)BitConverter.ToInt64(Read(process, parameters + 0x80, 8), 0);
    long size = BitConverter.ToInt64(Read(process, parameters + 0x3F0, 8), 0);
    if (environment == IntPtr.Zero || size <= 0 || size > 0x200000) return ' ';
    string text = "\0" + Encoding.Unicode.GetString(Read(process, environment, (int)size));
    int at = text.IndexOf("\0" + Name, StringComparison.Ordinal) + 1 + Name.Length;
    return at > Name.Length && at < text.Length ? text[at] : ' ';
  }

  /// The programs with a window on the screen that is not a console's.
  static HashSet<int> Windowed() {
    HashSet<int> found = new HashSet<int>();
    EnumWindows(delegate(IntPtr window, IntPtr unused) {
      if (!IsWindowVisible(window)) return true;
      string kind = ClassOf(window);
      if (kind != Classic && kind != Tab) found.Add(ProcessOf(window));
      return true;
    }, IntPtr.Zero);
    return found;
  }

  /// When a program was started, or 0.
  static long Started(int id) {
    IntPtr process = OpenProcess(0x1000, false, id);
    if (process == IntPtr.Zero) return 0;
    long created, ended, kernel, user;
    bool known = GetProcessTimes(process, out created, out ended, out kernel, out user);
    CloseHandle(process);
    return known ? created : 0;
  }

  static bool IsAgents(IntPtr window) {
    bool agent;
    if (agents.TryGetValue(window, out agent)) return agent;
    char whose = Whose(ProcessOf(window));
    if (whose != ' ') agents[window] = whose == '1';
    return whose == '1';
  }

  /// '1': an agent's program is behind this one, and no window the person could have used.
  /// '0': such a window is, or it was started to be seen. Nothing: neither is known.
  static char Whose(int id) {
    bool marked = false;
    long younger = long.MaxValue;
    HashSet<int> windowed = null;
    for (int step = 0; step < 64 && id > 4 && id != server; step++) {
      IntPtr process = OpenProcess(0x410, false, id);
      if (process == IntPtr.Zero) break;
      try {
        Basics basics;
        int length;
        long created, ended, kernel, user;
        // An id that was given out again: the real parent has ended.
        if (!GetProcessTimes(process, out created, out ended, out kernel, out user) || created > younger) break;
        younger = created;
        if (NtQueryInformationProcess(process, 0, out basics, Marshal.SizeOf(typeof(Basics)), out length) != 0) break;
        char mark = Mark(process, basics.Peb);
        if (mark == '0') return '0';
        if (marked && mark != '1') break;
        marked |= mark == '1';
        if (windowed == null) windowed = Windowed();
        if (windowed.Contains(id)) return '0';
        id = (int)basics.Parent;
      } finally {
        CloseHandle(process);
      }
    }
    return marked ? '1' : ' ';
  }

  // The window that was in front before one of an agent's, or none if that is not certain.
  static IntPtr before = IntPtr.Zero;

  static bool Ours(IntPtr window) {
    return asked.ContainsKey(window) || terminals.Contains(window) || ClassOf(window) == Classic && IsAgents(window);
  }

  static void Remember(IntPtr window) {
    IntPtr now = GetForegroundWindow();
    if (now != IntPtr.Zero && !Ours(now)) before = now;
    // It came to the front and has lost it again already.
    else if (now != window && !Ours(window)) before = IntPtr.Zero;
  }

  /// SC_HOTKEY: the window takes the front itself. Windows takes the message back from one that is
  /// busy for so long, or it would come when the person has turned to another one.
  static void Return(object window) {
    IntPtr unused;
    SendMessageTimeoutW((IntPtr)window, 0x112, (IntPtr)0xF150, (IntPtr)window, 2, 50, out unused);
  }

  /// Hides a window of an agent's. If it is in front, the window before it comes back.
  static void Hide(IntPtr window, uint what) {
    if (GetForegroundWindow() == window) {
      if (IsWindowVisible(before)) ThreadPool.QueueUserWorkItem(Return, before);
      // Else Windows gives the front back, but only when a window goes that was shown.
      if (what == Front) ShowWindowAsync(window, 8);
    }
    ShowWindowAsync(window, 0);
  }

  static void Seen(IntPtr hook, uint what, IntPtr window, int part, int child, uint thread, uint time) {
    if (part != 0 || window == IntPtr.Zero) return;
    string kind = ClassOf(window);
    if (kind == Terminal && what != Created) Ask(window);
    if (what == Front) Remember(window);
    // A window's id is given out again.
    if (what == Created && (kind == Classic || kind == Tab)) agents.Remove(window);
    if (kind != Classic || !IsAgents(window)) return;
    SetLayeredWindowAttributes(window, 0, 0, 2);
    if (what != Created) Hide(window, what);
  }

  // Windows Terminal: its window is there before it has said which program it shows.
  static Dictionary<IntPtr, int> asked = new Dictionary<IntPtr, int>();
  static List<IntPtr> terminals = new List<IntPtr>();
  static IntPtr timer = IntPtr.Zero;

  static void Ask(IntPtr window) {
    asked[window] = 60;
    Tick();
  }

  static void Tick() {
    foreach (IntPtr window in new List<IntPtr>(asked.Keys)) {
      bool any = false, all = true;
      EnumWindows(delegate(IntPtr shown, IntPtr unused) {
        if (ClassOf(shown) != Tab || GetAncestor(shown, 3) != window) return true;
        any = true;
        all = IsAgents(shown) && all;
        return true;
      }, IntPtr.Zero);
      bool known = any || --asked[window] <= 0;
      if (known) asked.Remove(window);
      if (any && all) {
        Hide(window, Shown);
        if (!terminals.Contains(window)) terminals.Add(window);
      } else if (known) {
        if (any) terminals.Remove(window);
        Remember(window);
      }
    }
    foreach (IntPtr window in terminals.ToArray()) {
      if (asked.ContainsKey(window) || IsWindowVisible(window)) continue;
      bool used = false;
      EnumWindows(delegate(IntPtr shown, IntPtr unused) {
        used = used || ClassOf(shown) == Tab && GetAncestor(shown, 3) == window;
        return !used;
      }, IntPtr.Zero);
      if (used) continue;
      // It stays open after a program that failed, and nobody could see or close it.
      if (IsWindow(window)) PostMessageW(window, 0x10, IntPtr.Zero, IntPtr.Zero);
      terminals.Remove(window);
    }
    if (timer != IntPtr.Zero) KillTimer(IntPtr.Zero, timer);
    timer = asked.Count + terminals.Count == 0 ? IntPtr.Zero
      : SetTimer(IntPtr.Zero, IntPtr.Zero, asked.Count > 0 ? 50u : 2000u, IntPtr.Zero);
  }

  public static void Run(int serverProcess) {
    server = serverProcess;
    Process self = Process.GetCurrentProcess();
    // It works for a few milliseconds per console, and those have to be the next ones.
    self.PriorityClass = ProcessPriorityClass.High;
    Event seen = Seen;
    foreach (uint what in new uint[] { Created, Shown, Front })
      SetWinEventHook(what, what, IntPtr.Zero, seen, 0, 0, 2);
    // Those already there, which also gets everything above compiled before the first new one.
    Whose(self.Id);
    ThreadPool.QueueUserWorkItem(Return, IntPtr.Zero);
    long since = Started(self.Id);
    EnumWindows(delegate(IntPtr window, IntPtr unused) {
      string kind = ClassOf(window);
      if ((kind == Classic || kind == Tab) && Started(ProcessOf(window)) < since) agents[window] = false;
      return true;
    }, IntPtr.Zero);
    Remember(IntPtr.Zero);
    EnumWindows(delegate(IntPtr window, IntPtr unused) {
      if (IsWindowVisible(window)) Seen(IntPtr.Zero, Shown, window, 0, 0, 0, 0);
      return true;
    }, IntPtr.Zero);
    Thread end = new Thread(delegate() { Console.In.ReadToEnd(); Environment.Exit(0); });
    end.IsBackground = true;
    end.Start();
    Console.Out.WriteLine("ready");
    Console.Out.Flush();
    GC.Collect();
    SetProcessWorkingSetSize(self.Handle, (IntPtr)(-1), (IntPtr)(-1));
    Message message;
    while (GetMessageW(out message, IntPtr.Zero, 0, 0) > 0) {
      if (message.Kind == 0x113) Tick();
      else DispatchMessageW(ref message);
    }
    GC.KeepAlive(seen);
  }
}
`

export const HIDDEN_CONSOLES_SCRIPT = `$source = @'
${CSHARP.trim()}
'@
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition $source
[HiddenConsoles]::Run([int]$args[0])
`

/** Starts the helper for what this process starts. It writes a line once it works. */
export function startHiddenConsoles(folder: string): ChildProcessWithoutNullStreams {
  const script = writeWindowsScript(folder, 'hidden-consoles', HIDDEN_CONSOLES_SCRIPT)
  return startWindowsScript(script, [String(process.pid)])
}

/** A helper that worked this long is started again at once when it ends, so never in a circle. */
const WORKED_MS = 60_000

/**
 * The helper of a server: started with its first agent, beside it and never waited for. It then
 * stays, since a program an agent left running can open a window long after the agent ended.
 * An agent may end it, as with `taskkill /im powershell.exe`, while many chats go on.
 */
export class HiddenConsoles {
  readonly #start: () => ChildProcessWithoutNullStreams
  #running = false
  #works = true

  constructor(start: () => ChildProcessWithoutNullStreams) {
    this.#start = start
  }

  agentStarts(): void {
    if (this.#running || !this.#works) return
    this.#running = true
    const since = performance.now()
    let ready = false
    let said = ''
    const ended = (why: string) => {
      if (!this.#running) return
      this.#running = false
      // Where it cannot run, such as with PowerShell forbidden, the next agent need not ask again.
      this.#works = ready
      console.error(`[server] console windows of agents are no longer hidden: ${why}`)
      if (ready && performance.now() - since >= WORKED_MS)
        setTimeout(() => this.agentStarts(), 1_000).unref()
    }
    try {
      const helper = this.#start()
      helper.stdout.on('data', () => (ready = true))
      helper.stderr.on('data', (data) => (said = (said + String(data)).slice(-500)))
      helper.once('error', (error) => ended(error.message))
      helper.once('close', (code) => ended(said.trim() || `the helper ended with ${code}`))
    } catch (error) {
      ended(error instanceof Error ? error.message : String(error))
    }
  }
}

let ofThisServer: HiddenConsoles | undefined

/**
 * For a server with this data folder. Only what starts one calls it, with the desktop app or
 * without, so no test starts the helper by accident.
 */
export function hideConsolesOfAgents(dataFolder: string): void {
  const folder = path.join(dataFolder, 'hidden-consoles')
  if (process.platform !== 'win32') return
  ofThisServer = new HiddenConsoles(() => {
    const helper = startHiddenConsoles(folder)
    // A server without the desktop app ends once nothing is left to do, and this is nothing.
    for (const held of [helper, helper.stdin, helper.stdout, helper.stderr] as Partial<Socket>[])
      held.unref?.()
    return helper
  })
}

export function agentStarts(): void {
  ofThisServer?.agentStarts()
}
