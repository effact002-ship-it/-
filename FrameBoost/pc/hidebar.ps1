# Hides Chrome's "... is sharing a window" bar for the local viewer (title contains the viewer address).
param([string]$match = 'localhost:8765', [int]$tries = 20)
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class HB { public delegate bool P(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(P p, IntPtr l);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
public static int Hide(string m){ int n=0; EnumWindows((h,l)=>{ if(IsWindowVisible(h)){ var s=new StringBuilder(512); GetWindowText(h,s,512); var t=s.ToString(); if(t.Contains(m) && !t.StartsWith("FrameBoost")){ ShowWindow(h,0); n++; } } return true; }, IntPtr.Zero); return n; } }
"@
for ($i = 0; $i -lt $tries; $i++) { $n = [HB]::Hide($match); if ($n -gt 0) { "hidden $n"; break }; Start-Sleep -Milliseconds 500 }
