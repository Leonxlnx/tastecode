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
 * A screenshot request carries "protect" and "label" too: the app's own top-level windows are
 * covered in the picture with a plain fill and the label (never sent uncovered: without the
 * list, or when the windows cannot be listed, the screenshot fails). A window the desktop leaves
 * out of captures (own-windows-hidden.ts) is not in the picture and needs no cover.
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
using System.Collections.Generic;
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
  delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr data);
  [DllImport("user32.dll", SetLastError = true)] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [StructLayout(LayoutKind.Sequential)]
  struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmFlush();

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

  // System-DPI aware (not per-monitor): coordinates are physical pixels of the main display as
  // long as its scale has not changed since sign-in; the cover takes the larger of the window
  // rectangle and DWM's always-physical frame for that case.
  public static void Init() { SetProcessDPIAware(); }

  static int Width() { return GetSystemMetrics(0); }
  static int Height() { return GetSystemMetrics(1); }

  public static string Screen() {
    return ",\"width\":" + Width() + ",\"height\":" + Height();
  }

  // The app's own top-level windows on this desktop: left, top, right, bottom per window. Hidden,
  // minimized and cloaked windows are left out, and so are windows left out of captures (the
  // pill), which the picture does not show anyway. Each rectangle is the larger of the window
  // rectangle and DWM's drawn frame: the helper is only system-DPI aware, and after a scale
  // change GetWindowRect may be virtualized while the DWM frame stays physical.
  static int[] OwnWindows() {
    if (protectedPids.Length == 0) throw new Exception("The app's own windows are not known, so no screenshot was taken.");
    List<int> found = new List<int>();
    string failure = null;
    bool ok = EnumWindows(delegate (IntPtr hwnd, IntPtr data) {
      if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
      int cloaked;
      if (DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      uint affinity;
      if (GetWindowDisplayAffinity(hwnd, out affinity) && affinity != 0) return true;
      if (!IsProtected(hwnd)) return true;
      RECT window;
      RECT frame;
      bool hasWindow = GetWindowRect(hwnd, out window);
      bool hasFrame = DwmGetWindowAttribute(hwnd, 9, out frame, Marshal.SizeOf(typeof(RECT))) == 0;
      if (!hasWindow && !hasFrame) {
        // No exception may cross the native callback: it ends the listing and fails below.
        failure = "The place of one of the app's windows could not be read, so no screenshot was taken.";
        return false;
      }
      found.AddRange(hasWindow && hasFrame
        ? Larger(new int[] { window.Left, window.Top, window.Right, window.Bottom }, new int[] { frame.Left, frame.Top, frame.Right, frame.Bottom })
        : hasWindow ? new int[] { window.Left, window.Top, window.Right, window.Bottom } : new int[] { frame.Left, frame.Top, frame.Right, frame.Bottom });
      return true;
    }, IntPtr.Zero);
    if (failure != null) throw new Exception(failure);
    if (!ok) throw new Exception("The windows on the screen could not be listed, so no screenshot was taken.");
    return found.ToArray();
  }

  // The rectangle holding both (left, top, right, bottom each).
  public static int[] Larger(int[] a, int[] b) {
    return new int[] { Math.Min(a[0], b[0]), Math.Min(a[1], b[1]), Math.Max(a[2], b[2]), Math.Max(a[3], b[3]) };
  }

  // Which parts of a picture (pw x ph) of the main display (sw x sh, physical pixels) to cover:
  // each of the app's windows WHOLE, whatever lies in front of it (a see-through window in front
  // cannot be told apart reliably, so a part of it overlapping the app turns grey too). rects: 4
  // numbers per window. Answer: 5 numbers per window on the screen, its index then x, y, width,
  // height in picture pixels, clipped to the screen and rounded outwards so no pixel is left.
  public static int[] CoverPlan(int sw, int sh, int pw, int ph, int[] rects) {
    List<int> plan = new List<int>();
    for (int i = 0; i + 3 < rects.Length; i += 4) {
      int left = Math.Max(0, rects[i]), top = Math.Max(0, rects[i + 1]);
      int right = Math.Min(sw, rects[i + 2]), bottom = Math.Min(sh, rects[i + 3]);
      if (right <= left || bottom <= top) continue;
      int x0 = (int)Math.Floor(left * (double)pw / sw);
      int y0 = (int)Math.Floor(top * (double)ph / sh);
      int x1 = Math.Min(pw, (int)Math.Ceiling(right * (double)pw / sw));
      int y1 = Math.Min(ph, (int)Math.Ceiling(bottom * (double)ph / sh));
      if (x1 > x0 && y1 > y0) plan.AddRange(new int[] { i / 4, x0, y0, x1 - x0, y1 - y0 });
    }
    return plan.ToArray();
  }

  // The previous screenshot's list and when it was read: a window minimized (its shrinking frame
  // is still drawn for a moment) or moved just before this capture is covered at its last place.
  static int[] previousRects = new int[0];
  static DateTime previousAt = DateTime.MinValue;

  public static bool SameRects(int[] a, int[] b) {
    if (a.Length != b.Length) return false;
    for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
    return true;
  }

  // Covers the given windows in the picture with a plain fill and the label, once per window.
  static void Cover(Bitmap picture, int sw, int sh, string label, int[] rects) {
    int[] plan = CoverPlan(sw, sh, picture.Width, picture.Height, rects);
    using (Graphics g = Graphics.FromImage(picture))
    using (SolidBrush fill = new SolidBrush(Color.FromArgb(40, 40, 40)))
    using (SolidBrush ink = new SolidBrush(Color.FromArgb(200, 200, 200))) {
      for (int i = 0; i + 4 < plan.Length; i += 5) g.FillRectangle(fill, plan[i + 1], plan[i + 2], plan[i + 3], plan[i + 4]);
      if (string.IsNullOrEmpty(label)) return;
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      using (Font font = new Font("Segoe UI", 11f, GraphicsUnit.Pixel))
      using (StringFormat centre = new StringFormat()) {
        centre.Alignment = StringAlignment.Center;
        centre.LineAlignment = StringAlignment.Center;
        for (int i = 0; i + 4 < plan.Length; i += 5) {
          if (plan[i + 3] < 60 || plan[i + 4] < 16) continue;
          g.DrawString(label, font, ink, new Rectangle(plan[i + 1], plan[i + 2], plan[i + 3], plan[i + 4]), centre);
        }
      }
    }
  }

  static Bitmap Capture(int sw, int sh) {
    Bitmap full = new Bitmap(sw, sh, PixelFormat.Format24bppRgb);
    try {
      using (Graphics g = Graphics.FromImage(full)) {
        g.CopyFromScreen(0, 0, 0, 0, new Size(sw, sh), CopyPixelOperation.SourceCopy);
      }
      return full;
    } catch (Exception) {
      full.Dispose();
      throw new Exception("The screen could not be read: it may be locked, or another desktop (such as a sign-in or UAC prompt) is shown.");
    }
  }

  public static string Screenshot(int width, int height, string label) {
    int sw = Width(), sh = Height();
    if (width < 1 || height < 1 || width > sw || height > sh) throw new Exception("bad picture size");
    // No list of the app's windows, no picture: it is never sent uncovered. The list is read
    // before and after the capture; when they differ a window moved meanwhile, and the capture
    // is taken again (three tries in all), then it fails.
    int[] before = OwnWindows();
    // A window left out of captures just now is out of the picture from the next frame on.
    DwmFlush();
    // Every read of this screenshot counts: a window seen in any of them is covered there.
    List<int> rects = new List<int>(before);
    Bitmap full = null;
    int[] after = null;
    for (int attempt = 0; ; attempt++) {
      full = Capture(sw, sh);
      after = OwnWindows();
      if (SameRects(before, after)) break;
      rects.AddRange(after);
      full.Dispose();
      full = null;
      if (attempt == 2) throw new Exception("The app's windows kept moving, so no screenshot was taken. Try again.");
      before = after;
    }
    // Covered too: the previous screenshot's windows, if it was less than a second ago.
    if ((DateTime.UtcNow - previousAt).TotalMilliseconds < 1000) rects.AddRange(previousRects);
    previousRects = after;
    previousAt = DateTime.UtcNow;
    using (full) {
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
        Cover(picture, sw, sh, label, rects.ToArray());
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

  // How a one-character key is pressed, from what VkKeyScan says of it on this keyboard (the key,
  // and in the high byte what it needs held: 1 Shift, 6 AltGr): "key" as it is, "shift" with
  // Shift held too, "text" as typed text. A shortcut cannot hold AltGr: its Ctrl and Alt would
  // make it another one.
  public static string Way(char ch, int scan, bool held) {
    bool known = scan != -1 && (scan & 0xFF) != 0xFF;
    int state = known ? (scan >> 8) & 0xFF : 0;
    if (!held) return known && state == 0 ? "key" : "text";
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) return "key";
    if (state > 1) throw new Exception("This keyboard cannot press \"" + ch + "\" together with other keys, so nothing was pressed. Use the app's own menu instead.");
    return state == 1 ? "shift" : "key";
  }

  public static void Press(string[] modifiers, string key) {
    bool extended;
    if (key.Length == 1) {
      string way = Way(key[0], VkKeyScan(key[0]), modifiers.Length > 0);
      if (way == "text") {
        GuardFocus();
        Send(new INPUT[] { Unicode(key[0], false), Unicode(key[0], true) });
        return;
      }
      if (way == "shift" && Array.IndexOf(modifiers, "shift") < 0) {
        string[] shifted = new string[modifiers.Length + 1];
        modifiers.CopyTo(shifted, 0);
        shifted[modifiers.Length] = "shift";
        modifiers = shifted;
      }
    }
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
      'screenshot' { $out = [HarnessComputer]::Screenshot([int]$request.width, [int]$request.height, [string]$request.label) }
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
