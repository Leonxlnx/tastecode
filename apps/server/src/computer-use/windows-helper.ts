/**
 * The Windows helper behind computer use: a Windows PowerShell 5.1 script (part of every
 * Windows 10 and 11) that compiles a small C# class once and then answers one JSON request per
 * line on stdin with one JSON line on stdout. It reads the screen with GDI (CopyFromScreen) and
 * moves the pointer and presses keys with SendInput, the same input path a person's mouse and
 * keyboard take, so it works with every app the user could click themselves (not with apps
 * running as administrator, which Windows shields from a normal process, nor on a locked screen).
 *
 * It is a script rather than a native module so no binary ships or needs building per
 * architecture; the server writes it into its own data folder and starts it with -File.
 *
 * Requests: {"id":n,"op":"screen"} | {"id":n,"op":"screenshot","width":w,"height":h}
 *   | {"id":n,"op":"click","x":x,"y":y,"button":"left","count":1}
 *   | {"id":n,"op":"type","text":"..."} | {"id":n,"op":"key","modifiers":["ctrl"],"key":"c"}
 *   | {"id":n,"op":"scroll","x":x,"y":y,"dx":0,"dy":3}
 * Every input request (click, scroll, type, key) carries "protect":[pid,...], the app's own
 * processes: input aimed at one of their windows (under the point, or with the keyboard focus)
 * is refused with the error "OWN_WINDOW" and nothing is sent; without the list no input goes.
 * Answers: {"id":n,"ok":true,...} or {"id":n,"ok":false,"error":"..."}; first {"ready":true}.
 * Coordinates are physical pixels of the main display: the process declares itself DPI aware.
 * Every click and wheel notch is one SendInput call that moves the pointer to the point it
 * checked and presses there, so the user's own mouse cannot move the pointer in between.
 */

const CSHARP = String.raw`
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class HarnessComputer {
  [StructLayout(LayoutKind.Sequential)]
  struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  struct INPUT { public uint type; public INPUTUNION u; }

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern short VkKeyScan(char ch);
  [DllImport("user32.dll")] static extern uint GetDoubleClickTime();
  [StructLayout(LayoutKind.Sequential)]
  struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

  // The app's own processes: no input goes to a window of theirs (an agent must not answer
  // the app's own questions). Sent with every input request; none known means no input.
  static int[] protectedPids = new int[0];
  public static void Protect(int[] pids) { protectedPids = pids ?? new int[0]; }

  static bool IsProtected(IntPtr hwnd) {
    if (protectedPids.Length == 0) throw new Exception("The app's own windows are not known, so no input was sent.");
    IntPtr[] windows = new IntPtr[] { hwnd, GetAncestor(hwnd, 2), GetAncestor(hwnd, 3) };
    foreach (IntPtr window in windows) {
      if (window == IntPtr.Zero) continue;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (Array.IndexOf(protectedPids, (int)pid) >= 0) return true;
    }
    return false;
  }

  static void GuardPoint(int x, int y) {
    POINT point = new POINT();
    point.X = x;
    point.Y = y;
    if (IsProtected(WindowFromPoint(point))) throw new Exception("OWN_WINDOW");
  }

  static void GuardFocus() {
    IntPtr focused = GetForegroundWindow();
    if (focused == IntPtr.Zero) throw new Exception("No window has the keyboard focus. Click into the app first.");
    if (IsProtected(focused)) throw new Exception("OWN_WINDOW");
  }

  const uint INPUT_MOUSE = 0;
  const uint INPUT_KEYBOARD = 1;
  const uint KEYEVENTF_EXTENDEDKEY = 0x1;
  const uint KEYEVENTF_KEYUP = 0x2;
  const uint KEYEVENTF_UNICODE = 0x4;
  const uint MOUSEEVENTF_MOVE = 0x1;
  const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
  const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  const uint MOUSEEVENTF_LEFTDOWN = 0x2;
  const uint MOUSEEVENTF_LEFTUP = 0x4;
  const uint MOUSEEVENTF_RIGHTDOWN = 0x8;
  const uint MOUSEEVENTF_RIGHTUP = 0x10;
  const uint MOUSEEVENTF_MIDDLEDOWN = 0x20;
  const uint MOUSEEVENTF_MIDDLEUP = 0x40;
  const uint MOUSEEVENTF_WHEEL = 0x800;
  const uint MOUSEEVENTF_HWHEEL = 0x1000;
  const int WHEEL_DELTA = 120;

  public static void Init() { SetProcessDPIAware(); }

  static int Width() { return GetSystemMetrics(0); }
  static int Height() { return GetSystemMetrics(1); }

  public static string Screen() {
    return ",\"width\":" + Width() + ",\"height\":" + Height();
  }

  public static string Screenshot(int width, int height) {
    int sw = Width(), sh = Height();
    if (width < 1 || height < 1 || width > sw || height > sh) throw new Exception("bad picture size");
    using (Bitmap full = new Bitmap(sw, sh, PixelFormat.Format24bppRgb)) {
      try {
        using (Graphics g = Graphics.FromImage(full)) {
          g.CopyFromScreen(0, 0, 0, 0, new Size(sw, sh), CopyPixelOperation.SourceCopy);
        }
      } catch (Exception) {
        throw new Exception("The screen could not be read: it may be locked, or another desktop (such as a sign-in or UAC prompt) is shown.");
      }
      Bitmap picture = full;
      if (width != sw || height != sh) {
        picture = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using (Graphics g = Graphics.FromImage(picture)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.CompositingQuality = CompositingQuality.HighQuality;
          g.DrawImage(full, 0, 0, width, height);
        }
      }
      try {
        using (MemoryStream stream = new MemoryStream()) {
          picture.Save(stream, ImageFormat.Png);
          return ",\"screenWidth\":" + sw + ",\"screenHeight\":" + sh + ",\"png\":\"" + Convert.ToBase64String(stream.ToArray()) + "\"";
        }
      } finally {
        if (picture != full) picture.Dispose();
      }
    }
  }

  static void Send(INPUT[] inputs) {
    if (inputs.Length == 0) return;
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (sent != inputs.Length) {
      throw new Exception("Windows blocked the input: the window under the pointer may belong to an app running as administrator, or the screen is locked.");
    }
  }

  // One coordinate as absolute SendInput input wants it: 0..65535 across the whole virtual
  // desktop (every monitor; the main one starts at 0, others may lie left of or above it),
  // aimed at the middle of the pixel so Windows' rounding back lands on that pixel.
  public static int Normalize(int value, int origin, int size) {
    if (size < 1) throw new Exception("Windows reported no screen.");
    long n = ((long)(value - origin) * 65536 + 32768) / size;
    return (int)Math.Max(0, Math.Min(65535, n));
  }

  // A pointer event pinned to (x, y): Windows moves the pointer there as part of this event.
  static INPUT At(int x, int y, uint flags, int data) {
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.u.mi.dx = Normalize(x, GetSystemMetrics(76), GetSystemMetrics(78));
    input.u.mi.dy = Normalize(y, GetSystemMetrics(77), GetSystemMetrics(79));
    input.u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | flags;
    input.u.mi.mouseData = unchecked((uint)data);
    return input;
  }

  static INPUT Key(ushort vk, bool up, bool extended) {
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.u.ki.wVk = vk;
    input.u.ki.dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (extended ? KEYEVENTF_EXTENDEDKEY : 0);
    return input;
  }

  static INPUT Unicode(char ch, bool up) {
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.u.ki.wScan = ch;
    input.u.ki.dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0);
    return input;
  }

  // Moves the pointer to (x, y) alone first and confirms it arrived there. Where Windows maps
  // the absolute point elsewhere (for example monitors with different scaling), the point the
  // check sees is not the one a press would reach: then nothing is pressed.
  static void PointTo(int x, int y) {
    int sw = Width(), sh = Height();
    if (x < 0 || y < 0 || x >= sw || y >= sh) throw new Exception("The point is outside the screen.");
    for (int attempt = 0; attempt < 3; attempt++) {
      Send(new INPUT[] { At(x, y, 0, 0) });
      for (int wait = 0; wait < 10; wait++) {
        Thread.Sleep(10);
        POINT at;
        if (GetCursorPos(out at) && at.X == x && at.Y == y) return;
      }
    }
    throw new Exception("The pointer did not stay on the point, so no click or scroll was sent. Try again; if it keeps failing, the screen's scaling may not be supported.");
  }

  public static void Click(int x, int y, string button, int count) {
    uint down = MOUSEEVENTF_LEFTDOWN, up = MOUSEEVENTF_LEFTUP;
    if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
    else if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
    GuardPoint(x, y);
    PointTo(x, y);
    int gap = (int)Math.Min(60, GetDoubleClickTime() / 4);
    for (int i = 0; i < count; i++) {
      GuardPoint(x, y);
      Send(new INPUT[] { At(x, y, 0, 0), At(x, y, down, 0), At(x, y, up, 0) });
      if (i + 1 < count) Thread.Sleep(gap);
    }
  }

  public static void Scroll(int x, int y, int dx, int dy) {
    GuardPoint(x, y);
    PointTo(x, y);
    for (int i = 0; i < Math.Abs(dy); i++) {
      GuardPoint(x, y);
      Send(new INPUT[] { At(x, y, 0, 0), At(x, y, MOUSEEVENTF_WHEEL, dy > 0 ? -WHEEL_DELTA : WHEEL_DELTA) });
      Thread.Sleep(15);
    }
    for (int i = 0; i < Math.Abs(dx); i++) {
      GuardPoint(x, y);
      Send(new INPUT[] { At(x, y, 0, 0), At(x, y, MOUSEEVENTF_HWHEEL, dx > 0 ? WHEEL_DELTA : -WHEEL_DELTA) });
      Thread.Sleep(15);
    }
  }

  public static void Type(string text) {
    foreach (char ch in text) {
      if (ch == '\r') continue;
      GuardFocus();
      if (ch == '\n') Send(new INPUT[] { Key(0x0D, false, false), Key(0x0D, true, false) });
      else if (ch == '\t') Send(new INPUT[] { Key(0x09, false, false), Key(0x09, true, false) });
      else Send(new INPUT[] { Unicode(ch, false), Unicode(ch, true) });
      Thread.Sleep(4);
    }
  }

  static ushort VirtualKey(string name, out bool extended) {
    extended = false;
    switch (name) {
      case "ctrl": return 0x11;
      case "shift": return 0x10;
      case "alt": return 0x12;
      case "meta": extended = true; return 0x5B;
      case "enter": return 0x0D;
      case "tab": return 0x09;
      case "escape": return 0x1B;
      case "backspace": return 0x08;
      case "space": return 0x20;
      case "capslock": return 0x14;
      case "printscreen": return 0x2C;
      case "delete": extended = true; return 0x2E;
      case "insert": extended = true; return 0x2D;
      case "up": extended = true; return 0x26;
      case "down": extended = true; return 0x28;
      case "left": extended = true; return 0x25;
      case "right": extended = true; return 0x27;
      case "home": extended = true; return 0x24;
      case "end": extended = true; return 0x23;
      case "pageup": extended = true; return 0x21;
      case "pagedown": extended = true; return 0x22;
      case "contextmenu": extended = true; return 0x5D;
    }
    if (name.Length >= 2 && name[0] == 'f') {
      int n;
      if (int.TryParse(name.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(0x70 + n - 1);
    }
    if (name.Length == 1) {
      char ch = name[0];
      if (ch >= 'a' && ch <= 'z') return (ushort)(0x41 + ch - 'a');
      if (ch >= '0' && ch <= '9') return (ushort)ch;
      short scan = VkKeyScan(ch);
      if (scan != -1 && (scan & 0xFF) != 0xFF) return (ushort)(scan & 0xFF);
    }
    throw new Exception("This keyboard has no key for \"" + name + "\".");
  }

  public static void Press(string[] modifiers, string key) {
    bool extended;
    ushort[] held = new ushort[modifiers.Length];
    bool[] heldExtended = new bool[modifiers.Length];
    for (int i = 0; i < modifiers.Length; i++) {
      held[i] = VirtualKey(modifiers[i], out extended);
      heldExtended[i] = extended;
    }
    ushort main = VirtualKey(key, out extended);
    INPUT[] inputs = new INPUT[held.Length * 2 + 2];
    int at = 0;
    for (int i = 0; i < held.Length; i++) inputs[at++] = Key(held[i], false, heldExtended[i]);
    inputs[at++] = Key(main, false, extended);
    inputs[at++] = Key(main, true, extended);
    for (int i = held.Length - 1; i >= 0; i--) inputs[at++] = Key(held[i], true, heldExtended[i]);
    GuardFocus();
    Send(inputs);
  }

  public static string Json(string text) {
    StringBuilder builder = new StringBuilder("\"");
    foreach (char ch in text) {
      if (ch == '"') builder.Append("\\\"");
      else if (ch == '\\') builder.Append("\\\\");
      else if (ch < 0x20 || ch > 0x7E) builder.Append("\\u").Append(((int)ch).ToString("x4"));
      else builder.Append(ch);
    }
    return builder.Append('"').ToString();
  }
}
`

const POWERSHELL = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing
[HarnessComputer]::Init()
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $id = 0
  try {
    $request = ConvertFrom-Json $line
    $id = [int]$request.id
    $out = ''
    [HarnessComputer]::Protect([int[]]@($request.protect | Where-Object { $null -ne $_ }))
    switch ([string]$request.op) {
      'screen' { $out = [HarnessComputer]::Screen() }
      'screenshot' { $out = [HarnessComputer]::Screenshot([int]$request.width, [int]$request.height) }
      'click' { [HarnessComputer]::Click([int]$request.x, [int]$request.y, [string]$request.button, [int]$request.count) }
      'scroll' { [HarnessComputer]::Scroll([int]$request.x, [int]$request.y, [int]$request.dx, [int]$request.dy) }
      'type' { [HarnessComputer]::Type([string]$request.text) }
      'key' { [HarnessComputer]::Press([string[]]@($request.modifiers | Where-Object { $_ }), [string]$request.key) }
      default { throw "unknown request" }
    }
    [Console]::Out.WriteLine('{"id":' + $id + ',"ok":true' + $out + '}')
  } catch {
    $message = $_.Exception.Message
    if ($_.Exception.InnerException) { $message = $_.Exception.InnerException.Message }
    [Console]::Out.WriteLine('{"id":' + $id + ',"ok":false,"error":' + [HarnessComputer]::Json([string]$message) + '}')
  }
  [Console]::Out.Flush()
}
`

/** The script file's text: the C# in a here-string, then the loop. */
export const WINDOWS_HELPER_SCRIPT = `$source = @'
${CSHARP.trim()}
'@
${POWERSHELL.trimStart()}`
