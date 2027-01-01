// Counts the console windows that programs open on Windows, and stands in for such programs.
// The tests compile it with the csc.exe of .NET Framework that comes with Windows (C# 5).
//
//   hold <ms> <file>       a console program: writes down what console it got, waits, ends
//   after <ms> <file>      the same, but waits first: what became of a window in the meantime
//   window <ms> <program> ...
//                          a program with a window: opens a console with the program from there,
//                          and closes its window after a while
//   tab <ms> <file>        a console program that Windows Terminal shows: a second one of these
//                          has the window of Windows Terminal, this one a tab in it. Later it
//                          shows that window again, and writes down what became of it
//   grab <ms> <file>       a console program that puts its own window in front after a while,
//                          writes that down, and stays a little longer
//   front <report> <kind> <program> ...
//                          a window that has the front and the keyboard, as the app has them,
//                          starts the program from there. When the program writes a line, a key
//                          is pressed. Writes down how long another window had the front, and
//                          whether the key arrived. Kind "busy": the window stands still when a
//                          console opens, and the person clicks on another one meanwhile.
//                          For a desktop nobody sits at: it takes the front and the mouse
//   launch <program> ...   what the python.exe of a virtual environment does: starts the real
//                          program, says nothing about a window, and waits for it
//   watch <report> <stop>  lists the console windows that appear on this desktop until the file
//                          <stop> exists
//   desktop <report> <limit ms> <program> ...
//                          the same for one program and everything it starts, on a hidden desktop
//                          of its own. The program gets no console, like the packaged app.
//
// A copy named emulator.exe or adb.exe answers like that program of the Android SDK.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class ConsoleWindows
{
    const int DetachedProcess = 0x8, CreateSuspended = 0x4, UseStandardHandles = 0x100;
    const uint Framed = 0x10CF0000, Popup = 0x90000000;
    const uint KillOnClose = 0x2000, GenericAll = 0x10000000, GenericReadWrite = 0xC0000000;

    delegate bool Visit(IntPtr window, IntPtr unused);
    delegate void Event(IntPtr hook, uint what, IntPtr window, int part, int child, uint thread, uint time);
    delegate IntPtr Answer(IntPtr window, uint message, IntPtr w, IntPtr l);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WindowClass
    {
        public uint Style;
        public Answer Answer;
        public int ClassExtra, WindowExtra;
        public IntPtr Instance, Icon, Cursor, Background;
        public string Menu, Name;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes
    {
        public int Size;
        public IntPtr Descriptor;
        public int Inherit;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public int Size;
        public string Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short ShowWindow, ReservedSize;
        public IntPtr ReservedBytes, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation
    {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JobLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinimumSet, MaximumSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
        public ulong Reads, Writes, Others, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
    [DllImport("user32.dll")]
    static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")]
    static extern bool EnumDesktopWindows(IntPtr desktop, Visit visit, IntPtr unused);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetClassNameW(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextW(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern ushort RegisterClassW(ref WindowClass kind);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowExW(uint extra, string kind, string title, uint style, int x, int y, int width, int height, IntPtr owner, IntPtr menu, IntPtr instance, IntPtr unused);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr DefWindowProcW(IntPtr window, uint message, IntPtr w, IntPtr l);
    [DllImport("user32.dll")]
    static extern IntPtr SetWindowLongPtrW(IntPtr window, int what, IntPtr value);
    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr window, int how);
    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")]
    static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")]
    static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    [DllImport("user32.dll")]
    static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")]
    static extern IntPtr SetWinEventHook(uint from, uint to, IntPtr module, Event call, uint process, uint thread, uint flags);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll")]
    static extern uint GetConsoleProcessList(uint[] processes, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(string name, uint access, int share, ref SecurityAttributes security, int disposition, int flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string file, StringBuilder line, IntPtr process, IntPtr thread, bool inherit, int flags, IntPtr environment, string folder, ref StartupInfo startup, out ProcessInformation created);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    static int Main(string[] args)
    {
        string self = Process.GetCurrentProcess().MainModule.FileName;
        switch (Path.GetFileName(self).ToLowerInvariant())
        {
            case "emulator.exe": return Emulator(args, Path.GetDirectoryName(self));
            case "adb.exe": Console.WriteLine("List of devices attached"); return 0;
        }
        switch (args.Length == 0 ? "" : args[0])
        {
            case "hold": return Hold(int.Parse(args[1]), args[2]);
            case "after": return After(int.Parse(args[1]), args[2]);
            case "window": return Window(int.Parse(args[1]), args[2], CommandLine(args, 3));
            case "tab": return Tab(int.Parse(args[1]), args[2], self);
            case "terminal": Console.WriteLine((long)Open("CASCADIA_HOSTING_WINDOW_CLASS", Framed)); Stay(120000); return 0;
            case "grab": return Grab(int.Parse(args[1]), args[2]);
            case "front":
                Front(args[1], args[2] == "busy", args[3], CommandLine(args, 4));
                // Windows still calls the windows of a program that ends, and .NET is gone by then.
                return TerminateProcess((IntPtr)(-1), 0) ? 0 : 1;
            case "launch": return Launch(args[1], CommandLine(args, 2));
            case "watch": return Watch(args[1], args[2]);
            case "desktop": return OnDesktop(args[1], int.Parse(args[2]), CommandLine(args, 3));
            default: return 2;
        }
    }

    static int Hold(int ms, string file)
    {
        Stopwatch time = Stopwatch.StartNew();
        bool console = GetConsoleProcessList(new uint[1], 1) > 0, window = false;
        // The console host shows its window a moment after the program has started.
        while (console && !window && time.ElapsedMilliseconds < ms / 2)
        {
            Thread.Sleep(20);
            window = IsWindowVisible(GetConsoleWindow());
        }
        Note(file, console, window);
        Thread.Sleep(Math.Max(0, ms - (int)time.ElapsedMilliseconds));
        return 0;
    }

    static int After(int ms, string file)
    {
        Thread.Sleep(ms);
        Note(file, GetConsoleProcessList(new uint[1], 1) > 0, IsWindowVisible(GetConsoleWindow()));
        return 0;
    }

    static int Grab(int ms, string file)
    {
        Thread.Sleep(ms);
        File.WriteAllText(file, SetForegroundWindow(GetConsoleWindow()) ? "in front" : "refused");
        Thread.Sleep(4000);
        return 0;
    }

    static void Note(string file, bool console, bool window)
    {
        File.WriteAllText(file, !console ? "no console" : window ? "a console in a window" : "a console without a window");
    }

    static int keys = 0;

    static readonly Answer Usual = delegate(IntPtr window, uint message, IntPtr w, IntPtr l)
    {
        if (message == 0x100) keys++;
        return DefWindowProcW(window, message, w, l);
    };

    static IntPtr Open(string name, uint style)
    {
        WindowClass kind = new WindowClass();
        kind.Answer = Usual;
        kind.Name = name;
        RegisterClassW(ref kind);
        return Must(CreateWindowExW(0, name, name, style, 50, 50, 400, 300, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero));
    }

    static void Stay(int ms)
    {
        for (Stopwatch time = Stopwatch.StartNew(); time.ElapsedMilliseconds < ms; Thread.Sleep(10)) Application.DoEvents();
    }

    static int Window(int ms, string program, string arguments)
    {
        Open("a window of the person", Framed);
        // The shell gives a console program a console of its own, as a click in that window would.
        ProcessStartInfo start = new ProcessStartInfo(program, arguments);
        start.UseShellExecute = true;
        Process.Start(start);
        Stay(ms);
        return 0;
    }

    static IntPtr Place(string name, int x)
    {
        IntPtr window = Open(name, Framed);
        // The first time Windows shows a window as its program was started: hidden.
        ShowWindow(window, 5);
        ShowWindow(window, 5);
        SetWindowPos(window, IntPtr.Zero, x, 50, 300, 300, 4);
        return window;
    }

    static bool Press()
    {
        int before = keys;
        keybd_event(0x41, 0, 0, UIntPtr.Zero);
        keybd_event(0x41, 0, 2, UIntPtr.Zero);
        Stay(500);
        return keys == before + 1;
    }

    static void Front(string report, bool busy, string program, string arguments)
    {
        IntPtr other = IntPtr.Zero, mine = IntPtr.Zero;
        Thread second = new Thread(delegate() { other = Place("another window of the person", 500); Stay(120000); });
        second.IsBackground = true;
        second.Start();
        while (other == IntPtr.Zero) Thread.Sleep(10);
        mine = Place("the window the person types in", 50);
        Stay(300);
        SetForegroundWindow(mine);
        Stay(300);
        if (GetForegroundWindow() != mine || !Press())
        {
            File.WriteAllText(report, "no front here");
            return;
        }

        bool opened = false, pressed = false, ended = false;
        Event seen = delegate(IntPtr hook, uint what, IntPtr window, int part, int child, uint thread, uint time)
        {
            StringBuilder kind = new StringBuilder(256);
            GetClassNameW(window, kind, kind.Capacity);
            opened |= part == 0 && kind.ToString() == "ConsoleWindowClass";
        };
        SetWinEventHook(0x8000, 0x8000, IntPtr.Zero, seen, 0, 0, 2);
        ProcessStartInfo start = new ProcessStartInfo(program, arguments);
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        double away = 0;
        Thread look = new Thread(delegate()
        {
            Stopwatch time = Stopwatch.StartNew();
            for (double last = 0; !ended; Thread.Sleep(1))
            {
                double now = time.Elapsed.TotalMilliseconds;
                if (GetForegroundWindow() != mine) away += now - last;
                last = now;
            }
        });
        using (Process app = Process.Start(start))
        {
            app.OutputDataReceived += delegate(object from, DataReceivedEventArgs line) { pressed |= line.Data != null; };
            app.BeginOutputReadLine();
            look.Start();
            while (busy && !opened && !app.HasExited) Stay(1);
            if (busy)
            {
                new Thread(delegate()
                {
                    Thread.Sleep(200);
                    SetCursorPos(650, 200);
                    mouse_event(2, 0, 0, 0, UIntPtr.Zero);
                    mouse_event(4, 0, 0, 0, UIntPtr.Zero);
                }).Start();
                Thread.Sleep(600);
            }
            while (!pressed && !app.HasExited) Stay(10);
            ended = true;
            look.Join();
            IntPtr front = GetForegroundWindow();
            string who = front == mine ? "the window" : front == other ? "the other window" : "something else";
            File.WriteAllText(report, (int)away + " ms away, then in front: " + who + (!busy && !Press() ? ", key lost" : ""));
            app.WaitForExit(20000);
        }
        GC.KeepAlive(seen);
    }

    static int Tab(int ms, string file, string self)
    {
        ProcessStartInfo start = new ProcessStartInfo(self, "terminal");
        start.UseShellExecute = false;
        start.RedirectStandardOutput = true;
        start.CreateNoWindow = true;
        using (Process other = Process.Start(start))
        {
            IntPtr terminal = (IntPtr)long.Parse(other.StandardOutput.ReadLine());
            // As the console host does it: its owner says in which window the tab is.
            SetWindowLongPtrW(Open("PseudoConsoleWindow", Popup), -8, terminal);
            Stay(ms);
            ShowWindow(terminal, 0);
            ShowWindow(terminal, 5);
            Stay(1000);
            Note(file, true, IsWindowVisible(terminal));
            other.Kill();
        }
        return 0;
    }

    static int Launch(string program, string arguments)
    {
        ProcessStartInfo start = new ProcessStartInfo(program, arguments);
        start.UseShellExecute = false;
        using (Process real = Process.Start(start))
        {
            real.WaitForExit();
            return real.ExitCode;
        }
    }

    /// Knows one phone. To start it, it starts the real emulator beside it, a second console program.
    static int Emulator(string[] args, string folder)
    {
        if (Array.IndexOf(args, "-list-avds") >= 0) Console.WriteLine("Phone");
        if (Array.IndexOf(args, "-avd") < 0) return 0;
        string note = Path.Combine(folder, "started-" + Process.GetCurrentProcess().Id + ".txt");
        return Launch(Path.Combine(folder, "qemu.exe"), CommandLine(new[] { "hold", "2000", note }, 0));
    }

    static int Watch(string report, string stop)
    {
        Dictionary<IntPtr, string> before = new Dictionary<IntPtr, string>(), found = new Dictionary<IntPtr, string>();
        Look(IntPtr.Zero, before, before);
        File.WriteAllText(report, "");
        while (!File.Exists(stop))
        {
            Look(IntPtr.Zero, before, found);
            Thread.Sleep(20);
        }
        Write(report, found);
        return 0;
    }

    static int OnDesktop(string report, int limit, string line)
    {
        Dictionary<IntPtr, string> none = new Dictionary<IntPtr, string>(), found = new Dictionary<IntPtr, string>();
        string name = "console-windows-" + Process.GetCurrentProcess().Id;
        IntPtr desktop = Must(CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, GenericAll, IntPtr.Zero));
        // Closing the job ends whatever is still running there: nobody could see or close it.
        IntPtr job = Must(CreateJobObjectW(IntPtr.Zero, IntPtr.Zero));
        JobLimits limits = new JobLimits();
        limits.Flags = KillOnClose;
        Must(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(JobLimits))));

        SecurityAttributes inherit = new SecurityAttributes();
        inherit.Size = Marshal.SizeOf(typeof(SecurityAttributes));
        inherit.Inherit = 1;
        IntPtr nothing = CreateFileW("NUL", GenericReadWrite, 3, ref inherit, 3, 0, IntPtr.Zero);
        StartupInfo startup = new StartupInfo();
        startup.Size = Marshal.SizeOf(typeof(StartupInfo));
        startup.Desktop = name;
        startup.Flags = UseStandardHandles;
        startup.Input = startup.Output = startup.Error = nothing;
        ProcessInformation created;
        Must(CreateProcessW(null, new StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, DetachedProcess | CreateSuspended, IntPtr.Zero, null, ref startup, out created));
        Must(AssignProcessToJobObject(job, created.Process));
        ResumeThread(created.Thread);

        Stopwatch time = Stopwatch.StartNew();
        bool ended = false;
        while (!ended && time.ElapsedMilliseconds < limit)
        {
            ended = WaitForSingleObject(created.Process, 20) == 0;
            Look(desktop, none, found);
        }
        Write(report, found);
        ListWindows(desktop);
        uint code;
        GetExitCodeProcess(created.Process, out code);
        CloseHandle(job);
        CloseDesktop(desktop);
        return ended ? (int)code : 3;
    }

    /// Notes every visible window of the console host and of Windows Terminal.
    static void Look(IntPtr desktop, Dictionary<IntPtr, string> known, Dictionary<IntPtr, string> found)
    {
        EnumDesktopWindows(desktop, delegate(IntPtr window, IntPtr unused)
        {
            if (known.ContainsKey(window) || found.ContainsKey(window) || !IsWindowVisible(window)) return true;
            StringBuilder kind = new StringBuilder(256), title = new StringBuilder(512);
            GetClassNameW(window, kind, kind.Capacity);
            string name = kind.ToString();
            if (name != "ConsoleWindowClass" && name != "CASCADIA_HOSTING_WINDOW_CLASS") return true;
            GetWindowTextW(window, title, title.Capacity);
            found[window] = name + ": " + title;
            return true;
        }, IntPtr.Zero);
    }

    /// Prints what the desktop holds at the end, for a count that is not what was expected.
    static void ListWindows(IntPtr desktop)
    {
        EnumDesktopWindows(desktop, delegate(IntPtr window, IntPtr unused)
        {
            StringBuilder kind = new StringBuilder(256);
            GetClassNameW(window, kind, kind.Capacity);
            Console.WriteLine((IsWindowVisible(window) ? "shown " : "hidden ") + kind);
            return true;
        }, IntPtr.Zero);
    }

    static void Write(string report, Dictionary<IntPtr, string> found)
    {
        File.WriteAllLines(report, new List<string>(found.Values).ToArray());
    }

    static string CommandLine(string[] args, int from)
    {
        StringBuilder line = new StringBuilder();
        for (int index = from; index < args.Length; index++)
            line.Append(line.Length > 0 ? " " : "").Append('"').Append(args[index]).Append('"');
        return line.ToString();
    }

    static IntPtr Must(IntPtr handle)
    {
        if (handle == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
        return handle;
    }

    static void Must(bool done)
    {
        if (!done) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
