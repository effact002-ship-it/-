# Put a temporary ASCII tag in front of a program's main window title so Chrome can auto-select it
# (Chrome's auto-select does not match Korean titles reliably, and Chrome does not list
# windows with an empty title, e.g. GOM Player's skinned main window). -restore puts the old title back.
# Picks the largest visible top-level window (at least 320x180) of the process.
param([string]$proc = 'GOM', [string]$tag = 'FBSRC', [switch]$restore)
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class RT {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool SetWindowText(IntPtr h, string s);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RC r);
  public struct RC { public int l, t, r, b; }
}
"@
$ids = @(Get-Process $proc -ErrorAction SilentlyContinue | % { $_.Id })
if (-not $ids) { 'NOPROC'; exit 1 }
$best = [IntPtr]::Zero; $bestA = 0; $bestT = ''
[RT]::EnumWindows({ param($h, $l)
  $p = 0; [RT]::GetWindowThreadProcessId($h, [ref]$p) | Out-Null
  if ($ids -contains $p -and [RT]::IsWindowVisible($h)) {
    $s = New-Object System.Text.StringBuilder 512; [RT]::GetWindowText($h, $s, 512) | Out-Null
    $r = New-Object RT+RC; [RT]::GetWindowRect($h, [ref]$r) | Out-Null
    $a = ($r.r - $r.l) * ($r.b - $r.t)
    if ($a -gt $script:bestA -and ($r.r - $r.l) -ge 320 -and ($r.b - $r.t) -ge 180) { $script:best = $h; $script:bestA = $a; $script:bestT = $s.ToString() }
  }
  return $true }, [IntPtr]::Zero) | Out-Null
if ($best -eq [IntPtr]::Zero) { 'NOWINDOW'; exit 1 }
if ($restore) { if ($bestT.StartsWith("$tag")) { $o = $bestT.Substring($tag.Length).TrimStart(); [RT]::SetWindowText($best, $o) | Out-Null }; 'RESTORED'; exit 0 }
if (-not $bestT.StartsWith("$tag")) { [RT]::SetWindowText($best, ("$tag " + $bestT).TrimEnd()) | Out-Null }
"TAGGED $bestA"
