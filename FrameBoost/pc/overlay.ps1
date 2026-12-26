# FrameBoost PC: make the viewer window a click-through, always-on-top overlay (like Lossless Scaling),
# so mouse and keyboard reach the video window underneath.
#   Ctrl+Shift+M : toggle click-through (turn it off to use the FrameBoost menu)
#   Ctrl+Shift+Q : quit interpolation
# Prints "QUIT" on stdout when Ctrl+Shift+Q is pressed; launch.js listens for it.
param([string]$title = 'FrameBoost PC')
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class OV {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("user32.dll")] public static extern bool SetLayeredWindowAttributes(IntPtr h, uint k, byte a, uint f);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);
  public static IntPtr Find(string t) { IntPtr r = IntPtr.Zero; EnumWindows((h, l) => { if (IsWindowVisible(h)) { var s = new StringBuilder(256); GetWindowText(h, s, 256); if (s.ToString().StartsWith(t)) { r = h; return false; } } return true; }, IntPtr.Zero); return r; }
  public static void Through(IntPtr h, bool on) {
    int ex = GetWindowLong(h, -20);
    ex |= 0x80000; // WS_EX_LAYERED
    if (on) ex |= 0x20; else ex &= ~0x20; // WS_EX_TRANSPARENT
    SetWindowLong(h, -20, ex);
    SetLayeredWindowAttributes(h, 0, 255, 2);
    SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x13); // HWND_TOPMOST, no move/size/activate
  }
}
"@
$h = [IntPtr]::Zero
for ($i = 0; $i -lt 100 -and $h -eq [IntPtr]::Zero; $i++) { $h = [OV]::Find($title); Start-Sleep -Milliseconds 200 }
if ($h -eq [IntPtr]::Zero) { 'NOWINDOW'; exit 1 }
$on = $true
[OV]::Through($h, $on); 'THROUGH ON'
$prevM = $false; $prevQ = $false
while ($true) {
  Start-Sleep -Milliseconds 40
  $ctrl = ([OV]::GetAsyncKeyState(0x11) -band 0x8000) -ne 0
  $shift = ([OV]::GetAsyncKeyState(0x10) -band 0x8000) -ne 0
  $m = $ctrl -and $shift -and (([OV]::GetAsyncKeyState(0x4D) -band 0x8000) -ne 0)
  $q = $ctrl -and $shift -and (([OV]::GetAsyncKeyState(0x51) -band 0x8000) -ne 0)
  if ($m -and -not $prevM) { $on = -not $on; [OV]::Through($h, $on); if ($on) { 'THROUGH ON' } else { 'THROUGH OFF' } }
  if ($q -and -not $prevQ) { 'QUIT'; exit 0 }
  $prevM = $m; $prevQ = $q
  if (-not [OV]::IsWindowVisible($h)) { exit 0 }
}
