// Tile capture helper for the local-only intelligence sidecar.
// One-shot: finds the target window by exact title, captures it at native
// pixel resolution via PrintWindow(PW_RENDERFULLCONTENT), then writes the
// full window PNG and/or per-tile banner crops.
// Compiled with the in-box .NET Framework 4.x compiler (C# 5 syntax only).
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;

class CaptureTool {
  [DllImport("user32.dll")] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetWindowDC(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int w, int h);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
  [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr dst, int x, int y, int w, int h, IntPtr src, int sx, int sy, uint rop);

  struct RECT { public int Left, Top, Right, Bottom; }

  const uint PW_RENDERFULLCONTENT = 0x00000002;
  const uint SRCCOPY = 0x00CC0020;

  // usage: capture.exe --title "Global Video Wall" --out full.png [--crop x,y,w,h,out.png]...
  static int Main(string[] args) {
    string title = null;
    string fullOut = null;
    var crops = new List<string>();
    for (int i = 0; i < args.Length; i++) {
      if (args[i] == "--title" && i + 1 < args.Length) title = args[++i];
      else if (args[i] == "--out" && i + 1 < args.Length) fullOut = args[++i];
      else if (args[i] == "--crop" && i + 1 < args.Length) crops.Add(args[++i]);
    }
    if (title == null) { Console.Error.WriteLine("ERROR missing --title"); return 2; }

    IntPtr hwnd = FindWindowEx(IntPtr.Zero, IntPtr.Zero, null, title);
    // exact title match fallback: enumerate top-level windows for exact match
    if (hwnd == IntPtr.Zero) {
      hwnd = FindWindowExact(title);
    }
    if (hwnd == IntPtr.Zero) { Console.Error.WriteLine("ERROR window-not-found: " + title); return 3; }
    if (!IsWindowVisible(hwnd)) { Console.Error.WriteLine("ERROR window-not-visible"); return 4; }
    if (IsIconic(hwnd)) { Console.Error.WriteLine("ERROR window-minimized"); return 5; }

    RECT rc;
    GetWindowRect(hwnd, out rc);
    int w = rc.Right - rc.Left, h = rc.Bottom - rc.Top;
    Console.WriteLine("window " + w + "x" + h + " at " + rc.Left + "," + rc.Top);

    IntPtr wdc = GetWindowDC(hwnd);
    IntPtr memdc = CreateCompatibleDC(wdc);
    IntPtr bmp = CreateCompatibleBitmap(wdc, w, h);
    IntPtr old = SelectObject(memdc, bmp);
    bool ok = PrintWindow(hwnd, memdc, PW_RENDERFULLCONTENT);
    if (!ok) {
      // fallback to BitBlt from window DC
      ok = BitBlt(memdc, 0, 0, w, h, wdc, 0, 0, SRCCOPY);
      Console.WriteLine("method bitblt");
    } else {
      Console.WriteLine("method printwindow-fullcontent");
    }
    SelectObject(memdc, old);

    if (!ok) { Console.Error.WriteLine("ERROR capture-failed"); return 6; }

    using (Bitmap full = Image.FromHbitmap(bmp)) {
      // blank-pixel sanity: measure mean brightness of a centre strip
      double mean = MeanBrightness(full);
      Console.WriteLine("mean-brightness " + mean.ToString("F1"));
      if (mean < 2.0) Console.WriteLine("WARN capture-mostly-black");
      if (fullOut != null) {
        full.Save(fullOut, ImageFormat.Png);
        Console.WriteLine("saved " + fullOut);
      }
      foreach (var c in crops) {
        var parts = c.Split(',');
        if (parts.Length != 5) { Console.Error.WriteLine("ERROR bad-crop: " + c); continue; }
        int cx = int.Parse(parts[0]), cy = int.Parse(parts[1]), cw = int.Parse(parts[2]), ch = int.Parse(parts[3]);
        string cout = parts[4];
        if (cx < 0) { cw += cx; cx = 0; }
        if (cy < 0) { ch += cy; cy = 0; }
        if (cx + cw > full.Width) cw = full.Width - cx;
        if (cy + ch > full.Height) ch = full.Height - cy;
        if (cw < 8 || ch < 8) {
          Console.Error.WriteLine("ERROR crop-out-of-range: " + c);
          continue;
        }
        using (Bitmap crop = full.Clone(new Rectangle(cx, cy, cw, ch), full.PixelFormat)) {
          crop.Save(cout, ImageFormat.Png);
          Console.WriteLine("saved " + cout + " " + cw + "x" + ch);
        }
      }
    }

    DeleteObject(bmp);
    DeleteDC(memdc);
    ReleaseDC(hwnd, wdc);
    return 0;
  }

  delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lparam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lparam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr hwnd);

  static string exactMatchTitle;
  static IntPtr exactMatchHwnd;
  static bool EnumCb(IntPtr hwnd, IntPtr lp) {
    int len = GetWindowTextLength(hwnd);
    if (len > 0) {
      var sb = new StringBuilder(len + 1);
      GetWindowText(hwnd, sb, sb.Capacity);
      if (sb.ToString() == exactMatchTitle) { exactMatchHwnd = hwnd; return false; }
    }
    return true;
  }
  static IntPtr FindWindowExact(string title) {
    exactMatchTitle = title;
    exactMatchHwnd = IntPtr.Zero;
    EnumWindows(EnumCb, IntPtr.Zero);
    return exactMatchHwnd;
  }

  static double MeanBrightness(Bitmap bmp) {
    // sample a coarse grid across the image; fast enough for a sanity check
    double sum = 0; int n = 0;
    int stepX = Math.Max(1, bmp.Width / 40), stepY = Math.Max(1, bmp.Height / 24);
    for (int y = stepY / 2; y < bmp.Height; y += stepY) {
      for (int x = stepX / 2; x < bmp.Width; x += stepX) {
        Color c = bmp.GetPixel(x, y);
        sum += (c.R + c.G + c.B) / 3.0;
        n++;
      }
    }
    return n > 0 ? sum / n : 0;
  }
}
