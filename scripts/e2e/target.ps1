# A private text window for the E2E tests: the only place a self-test may type or paste into.
# Logs every change of its text (Unix time in ms, JSON string) and every focus change to $Log.
#   -Title      window title ("VF Test Target" is the one the app is allowed to write into)
#   -FocusAtMs  take the keyboard focus this long after start (0 = at once)
#   -Seconds    close after this long; also closes when the file $Log.stop appears
param([string]$Log, [string]$Title = 'VF Test Target', [int]$FocusAtMs = 0, [int]$Seconds = 90, [int]$Left = 40)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class VfFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  // Windows only lets the app that had the last input take the focus: send an unassigned key
  // (0xE8, does nothing anywhere) first, then take it.
  public static bool Take(IntPtr h) {
    for (int i = 0; i < 5 && GetForegroundWindow() != h; i++) {
      keybd_event(0xE8, 0, 0, UIntPtr.Zero); keybd_event(0xE8, 0, 2, UIntPtr.Zero);
      SetForegroundWindow(h);
      System.Threading.Thread.Sleep(30);
    }
    return GetForegroundWindow() == h;
  }
}
"@
$enc = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($Log, '', $enc)
function Write-Line([string]$s) { [IO.File]::AppendAllText($Log, $s + "`n", $enc) }

$f = New-Object Windows.Forms.Form
$f.Text = $Title
$f.TopMost = $true
$f.StartPosition = 'Manual'
$f.Left = $Left; $f.Top = 40; $f.Width = 720; $f.Height = 300
$tb = New-Object Windows.Forms.TextBox
$tb.Multiline = $true; $tb.AcceptsReturn = $true; $tb.Dock = 'Fill'; $tb.ScrollBars = 'Vertical'
$tb.Font = New-Object Drawing.Font('Segoe UI', 11)
$f.Controls.Add($tb)

$sw = [Diagnostics.Stopwatch]::StartNew()
$script:last = ''
$script:focused = $null
$script:tookFocus = $false
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 20
$timer.Add_Tick({
  $ms = $sw.ElapsedMilliseconds
  if (-not $script:tookFocus -and $ms -ge $FocusAtMs) {
    $script:tookFocus = $true
    $ok = [VfFocus]::Take($f.Handle)
    $tb.Focus() | Out-Null
    Write-Line ("{0}`t#take {1}" -f [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(), $ok)
  }
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($tb.Text -ne $script:last) {
    $script:last = $tb.Text
    Write-Line ("{0}`t{1}" -f $now, (ConvertTo-Json -Compress -InputObject $tb.Text))
  }
  $fg = [VfFocus]::GetForegroundWindow() -eq $f.Handle
  if ($fg -ne $script:focused) { $script:focused = $fg; Write-Line ("{0}`t#focus {1}" -f $now, $fg) }
  if ((Test-Path ($Log + '.stop')) -or $sw.Elapsed.TotalSeconds -gt $Seconds) { $timer.Stop(); $f.Close() }
})
$f.Add_Shown({ $timer.Start() })
[Windows.Forms.Application]::Run($f)
Write-Line ("{0}`t#closed" -f [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
