# dsh-approval-brief: topmost approval popup helper (Windows PowerShell 5.1, STA).
#
# This file is intentionally ASCII-only: every user-visible string arrives in the
# UTF-8 state file written by topmost.js, so Windows PowerShell 5.1 cannot garble
# Chinese (or any other) text that lives in the script itself.
#
# Contract:
#   - topmost.js writes the state file atomically (tmp + rename).
#   - This helper polls it, shows a small always-on-top WinForms window while
#     DSH is NOT the foreground window (or while a force-visible test notice is
#     present), and hides itself as soon as DSH is focused again.
#   - It never decides an approval. The window only mirrors the request and can
#     bring DSH back to the front; the real allow/reject controls stay in the
#     in-page approval card.
#   - It exits when the host process is gone or when the state stayed empty for
#     a while. A ready file is written once the window exists, which lets the
#     host verify the channel from the settings page (test button).

param(
  [Parameter(Mandatory = $true)][string]$StateFile,
  [Parameter(Mandatory = $true)][string]$ReadyFile,
  [Parameter(Mandatory = $true)][int]$HostPid,
  [int]$DshPid = 0,
  [string]$ResultFile = '',
  [string]$ErrorFile = '',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

function Read-PopupState {
  try {
    if (-not (Test-Path -LiteralPath $StateFile)) { return $null }
    $raw = [System.IO.File]::ReadAllText($StateFile)
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    return ($raw | ConvertFrom-Json)
  } catch {
    return $null
  }
}

if ($DryRun) {
  $state = Read-PopupState
  if ($null -eq $state) {
    $failed = '{"ok":false,"reason":"state-unavailable"}'
    [Console]::Out.WriteLine($failed)
    if ($ResultFile -ne '') {
      try { [System.IO.File]::WriteAllText($ResultFile, $failed) } catch { }
    }
    exit 1
  }
  $lines = @()
  if ($null -ne $state.ui -and $null -ne $state.ui.lines) { $lines = @($state.ui.lines) }
  $signature = ''
  if ($null -ne $state.signature) { $signature = [string]$state.signature }
  $result = [ordered]@{
    ok = $true
    signatureLength = $signature.Length
    lineCount = $lines.Count
  }
  $rendered = ($result | ConvertTo-Json -Compress)
  [Console]::Out.WriteLine($rendered)
  if ($ResultFile -ne '') {
    try { [System.IO.File]::WriteAllText($ResultFile, $rendered) } catch { }
  }
  exit 0
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DshApprovalBriefWin {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int command);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
}
"@

$script:Form = $null
$script:TitleLabel = $null
$script:BodyLabel = $null
$script:HintLabel = $null
$script:FocusButton = $null
$script:CloseButton = $null
$script:Shown = $false
$script:Exiting = $false
$script:LastSignature = $null
$script:DismissedSignature = ''
$script:EmptySince = $null
$script:Tick = 0
$script:DshProcessId = 0
$script:PopupWidth = 420
$script:EmptyIdleMs = 10000

function Get-WindowHandles {
  param([int]$WantedProcessId)
  $result = New-Object 'System.Collections.Generic.List[System.IntPtr]'
  if ($WantedProcessId -le 0) { return $result.ToArray() }
  $callback = [DshApprovalBriefWin+EnumWindowsProc]{
    param([IntPtr]$WindowHandle, [IntPtr]$Unused)
    $owner = [uint32]0
    [DshApprovalBriefWin]::GetWindowThreadProcessId($WindowHandle, [ref]$owner) | Out-Null
    if ([int]$owner -eq [int]$script:WantedPid -and
        [DshApprovalBriefWin]::IsWindowVisible($WindowHandle) -and
        [DshApprovalBriefWin]::GetWindowTextLength($WindowHandle) -gt 0) {
      $script:WindowHandleSink.Add($WindowHandle) | Out-Null
    }
    return $true
  }
  $script:WantedPid = $WantedProcessId
  $script:WindowHandleSink = $result
  [DshApprovalBriefWin]::EnumWindows($callback, [IntPtr]::Zero) | Out-Null
  return $result.ToArray()
}

function Test-DshForeground {
  if ($script:DshProcessId -le 0) { return $false }
  $foreground = [DshApprovalBriefWin]::GetForegroundWindow()
  if ($foreground -eq [IntPtr]::Zero) { return $false }
  $root = [DshApprovalBriefWin]::GetAncestor($foreground, 2)
  $owner = [uint32]0
  [DshApprovalBriefWin]::GetWindowThreadProcessId($root, [ref]$owner) | Out-Null
  return ([int]$owner -eq [int]$script:DshProcessId)
}

function Focus-Dsh {
  try {
    $handles = Get-WindowHandles $script:DshProcessId
    if ($handles.Length -gt 0) {
      $target = $handles[0]
      [DshApprovalBriefWin]::ShowWindow($target, 9) | Out-Null
      [DshApprovalBriefWin]::BringWindowToTop($target) | Out-Null
      if ([DshApprovalBriefWin]::SetForegroundWindow($target)) { return }
    }
    Start-Process 'dsh://open' -ErrorAction SilentlyContinue | Out-Null
  } catch {
    # Raising DSH is best effort; the popup stays usable if it fails.
  }
}

function Measure-LabelHeight {
  param([string]$Text, [System.Drawing.Font]$Font, [int]$Width)
  if ([string]::IsNullOrEmpty($Text)) { return 0 }
  $size = [System.Windows.Forms.TextRenderer]::MeasureText(
    $Text,
    $Font,
    (New-Object System.Drawing.Size($Width, 2000)),
    [System.Windows.Forms.TextFormatFlags]::WordBreak)
  return [Math]::Max(18, [Math]::Min(260, $size.Height + 6))
}

$fontName = 'Segoe UI'
try {
  $installed = (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }
  if ($installed -contains 'Microsoft YaHei UI') { $fontName = 'Microsoft YaHei UI' }
} catch {
  $fontName = 'Segoe UI'
}

try {
  $script:DshProcessId = $DshPid
  if ($script:DshProcessId -gt 0) {
    # The host ppid is not always the Electron process that owns the window; fall
    # back to the process name when no window belongs to it.
    try {
      if ((Get-WindowHandles $script:DshProcessId).Length -eq 0) { $script:DshProcessId = 0 }
    } catch {
      $script:DshProcessId = 0
    }
  }
  if ($script:DshProcessId -le 0) {
    try {
      $candidate = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 } |
        Select-Object -First 1
      if ($null -ne $candidate) { $script:DshProcessId = [int]$candidate.Id }
    } catch {
      $script:DshProcessId = 0
    }
  }

  $script:Form = New-Object System.Windows.Forms.Form
  $script:Form.Text = 'DSH'
  $script:Form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow
  $script:Form.ShowInTaskbar = $false
  $script:Form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
  $script:Form.MinimizeBox = $false
  $script:Form.MaximizeBox = $false
  $script:Form.BackColor = [System.Drawing.Color]::FromArgb(30, 32, 37)
  $script:Form.ForeColor = [System.Drawing.Color]::FromArgb(232, 232, 232)
  $script:Form.Font = New-Object -TypeName System.Drawing.Font -ArgumentList $fontName, 9
  # Deliberately NOT $Form.TopMost = $true: WinForms activates a topmost form on
  # its first show, which would steal focus from whatever app the user is in.
  # The window becomes topmost through SetWindowPos(HWND_TOPMOST, SWP_NOACTIVATE)
  # after ShowWindow(SW_SHOWNOACTIVATE), which keeps the foreground unchanged.
  $script:Form.Width = $script:PopupWidth
  $script:Form.Height = 200

  $script:TitleLabel = New-Object System.Windows.Forms.Label
  $script:TitleLabel.AutoSize = $false
  $script:TitleLabel.UseMnemonic = $false
  $script:TitleLabel.Font = New-Object -TypeName System.Drawing.Font -ArgumentList $fontName, 10, ([System.Drawing.FontStyle]::Bold)
  $script:TitleLabel.ForeColor = [System.Drawing.Color]::FromArgb(255, 255, 255)
  $script:TitleLabel.Text = 'DSH'
  $script:TitleLabel.Left = 14
  $script:TitleLabel.Top = 10
  $script:TitleLabel.Width = $script:PopupWidth - 28
  $script:TitleLabel.Height = 22
  $script:Form.Controls.Add($script:TitleLabel)

  $script:BodyLabel = New-Object System.Windows.Forms.Label
  $script:BodyLabel.AutoSize = $false
  $script:BodyLabel.UseMnemonic = $false
  $script:BodyLabel.ForeColor = [System.Drawing.Color]::FromArgb(232, 232, 232)
  $script:BodyLabel.Left = 14
  $script:BodyLabel.Top = 38
  $script:BodyLabel.Width = $script:PopupWidth - 28
  $script:BodyLabel.Height = 40
  $script:Form.Controls.Add($script:BodyLabel)

  $script:HintLabel = New-Object System.Windows.Forms.Label
  $script:HintLabel.AutoSize = $false
  $script:HintLabel.UseMnemonic = $false
  $script:HintLabel.Font = New-Object -TypeName System.Drawing.Font -ArgumentList $fontName, 8
  $script:HintLabel.ForeColor = [System.Drawing.Color]::FromArgb(160, 164, 171)
  $script:HintLabel.Left = 14
  $script:HintLabel.Top = 82
  $script:HintLabel.Width = $script:PopupWidth - 28
  $script:HintLabel.Height = 32
  $script:Form.Controls.Add($script:HintLabel)

  $script:FocusButton = New-Object System.Windows.Forms.Button
  $script:FocusButton.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
  $script:FocusButton.FlatAppearance.BorderSize = 0
  $script:FocusButton.BackColor = [System.Drawing.Color]::FromArgb(59, 111, 224)
  $script:FocusButton.ForeColor = [System.Drawing.Color]::White
  $script:FocusButton.Height = 30
  $script:FocusButton.Width = 150
  $script:FocusButton.Text = 'DSH'
  $script:Form.Controls.Add($script:FocusButton)

  $script:CloseButton = New-Object System.Windows.Forms.Button
  $script:CloseButton.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
  $script:CloseButton.FlatAppearance.BorderSize = 0
  $script:CloseButton.BackColor = [System.Drawing.Color]::FromArgb(58, 61, 68)
  $script:CloseButton.ForeColor = [System.Drawing.Color]::White
  $script:CloseButton.Height = 30
  $script:CloseButton.Width = 80
  $script:CloseButton.Text = 'Close'
  $script:Form.Controls.Add($script:CloseButton)

  $script:FocusAction = {
    Focus-Dsh
  }
  $script:CloseAction = {
    if ($null -ne $script:LastSignature) { $script:DismissedSignature = [string]$script:LastSignature }
    if ($null -ne $script:Form) { [DshApprovalBriefWin]::ShowWindow($script:Form.Handle, 0) | Out-Null }
    $script:Shown = $false
  }
  $script:FocusButton.Add_Click({ & $script:FocusAction })
  $script:CloseButton.Add_Click({ & $script:CloseAction })
  $script:Form.Add_FormClosing({
    param($Sender, $EventArgs)
    if (-not $script:Exiting) {
      $EventArgs.Cancel = $true
      & $script:CloseAction
    }
  })

  function Update-PopupContent {
    param($State)
    $ui = $State.ui
    if ($null -eq $ui) { return }
    $title = [string]$ui.title
    $lines = @()
    if ($null -ne $ui.lines) { $lines = @($ui.lines) }
    $body = ($lines | ForEach-Object { [string]$_ }) -join "`r`n"
    $hint = [string]$ui.hint
    $focusLabel = [string]$ui.focusLabel
    $closeLabel = [string]$ui.closeLabel
    if ($focusLabel -eq '') { $focusLabel = 'DSH' }
    if ($closeLabel -eq '') { $closeLabel = 'Close' }

    $script:Form.Text = $title
    $script:TitleLabel.Text = $title
    $script:BodyLabel.Text = $body
    $script:HintLabel.Text = $hint
    $script:FocusButton.Text = $focusLabel
    $script:CloseButton.Text = $closeLabel

    $contentWidth = $script:PopupWidth - 28
    $bodyHeight = Measure-LabelHeight -Text $body -Font $script:BodyLabel.Font -Width $contentWidth
    $hintHeight = Measure-LabelHeight -Text $hint -Font $script:HintLabel.Font -Width $contentWidth
    $bodyTop = 38
    $hintTop = $bodyTop + [Math]::Max(18, $bodyHeight) + 8
    $buttonsTop = $hintTop + [Math]::Max(16, $hintHeight) + 10
    $clientHeight = $buttonsTop + 30 + 12

    $script:BodyLabel.Top = $bodyTop
    $script:BodyLabel.Height = [Math]::Max(18, $bodyHeight)
    $script:HintLabel.Top = $hintTop
    $script:HintLabel.Height = [Math]::Max(16, $hintHeight)
    $script:CloseButton.Left = $script:PopupWidth - 14 - $script:CloseButton.Width
    $script:FocusButton.Left = $script:CloseButton.Left - 8 - $script:FocusButton.Width
    $script:FocusButton.Top = $buttonsTop
    $script:CloseButton.Top = $buttonsTop

    $script:Form.ClientSize = New-Object System.Drawing.Size($script:PopupWidth, $clientHeight)
    try {
      $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
      $script:Form.Left = $area.Right - $script:Form.Width - 16
      $script:Form.Top = $area.Bottom - $script:Form.Height - 16
    } catch {
      $script:Form.Left = 40
      $script:Form.Top = 40
    }
  }

  function Show-PopupWindow {
    if ($script:Shown) { return }
    try {
      $handle = $script:Form.Handle
      # Show without activating, then add WS_EX_TOPMOST without activating.
      # (Setting Form.TopMost would activate the window on some WinForms builds.)
      [DshApprovalBriefWin]::ShowWindow($handle, 4) | Out-Null
      $HWND_TOPMOST = [IntPtr](-1)
      $SWP_NOSIZE = 0x0001
      $SWP_NOMOVE = 0x0002
      $SWP_NOACTIVATE = 0x0010
      [DshApprovalBriefWin]::SetWindowPos(
        $handle,
        $HWND_TOPMOST,
        0, 0, 0, 0,
        ($SWP_NOSIZE -bor $SWP_NOMOVE -bor $SWP_NOACTIVATE)) | Out-Null
      $script:Shown = $true
    } catch {
      # Keep the helper alive; the next poll retries.
    }
  }

  function Hide-PopupWindow {
    if (-not $script:Shown) { return }
    try {
      [DshApprovalBriefWin]::ShowWindow($script:Form.Handle, 0) | Out-Null
    } catch {
      # Ignore: a hidden window is best effort.
    }
    $script:Shown = $false
  }

  # Force the native handle while hidden; then tell the host the channel is up.
  $null = $script:Form.Handle
  try {
    [System.IO.File]::WriteAllText($ReadyFile, ('{"pid":' + $PID + ',"at":"' + (Get-Date).ToUniversalTime().ToString('o') + '"}'))
  } catch {
    # The host falls back to the timeout path if the ready file cannot be written.
  }

  while ($true) {
    $script:Tick = $script:Tick + 1
    if ($script:Tick % 4 -eq 0) {
      $hostProcess = Get-Process -Id $HostPid -ErrorAction SilentlyContinue
      if ($null -eq $hostProcess) { break }
    }

    $state = Read-PopupState
    $hasContent = $false
    $forceVisible = $false
    if ($null -ne $state) {
      $signature = ''
      if ($null -ne $state.signature) { $signature = [string]$state.signature }
      $hasContent = ($signature -ne '')
      if ($hasContent) {
        if ($signature -ne $script:LastSignature) {
          Update-PopupContent -State $state
          $script:LastSignature = $signature
          if ($script:DismissedSignature -ne $signature) { $script:DismissedSignature = '' }
        }
        if ($null -ne $state.notices) {
          foreach ($notice in @($state.notices)) {
            if ($null -ne $notice -and $notice.force -eq $true) { $forceVisible = $true }
          }
        }
      } else {
        $script:LastSignature = ''
      }
    }

    $visible = $hasContent -and $forceVisible
    if ($hasContent -and -not $forceVisible -and $script:DismissedSignature -ne $script:LastSignature) {
      $visible = -not (Test-DshForeground)
    }
    if ($null -eq $state) { $visible = $false }

    if ($visible) {
      Show-PopupWindow
    } else {
      Hide-PopupWindow
    }

    if ($hasContent) {
      $script:EmptySince = $null
    } elseif ($null -eq $script:EmptySince) {
      $script:EmptySince = Get-Date
    }
    if ($null -ne $script:EmptySince -and ((Get-Date) - $script:EmptySince).TotalMilliseconds -gt $script:EmptyIdleMs) {
      break
    }

    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 300
  }

  $script:Exiting = $true
  try {
    $script:Form.Close()
    $script:Form.Dispose()
  } catch {
    # Nothing left to clean up.
  }
  exit 0
} catch {
  $message = 'dsh-approval-brief topmost helper failed: ' + $_.Exception.Message
  [Console]::Error.WriteLine($message)
  if ($ErrorFile -ne '') {
    try { [System.IO.File]::WriteAllText($ErrorFile, $message) } catch { }
  }
  exit 1
}
