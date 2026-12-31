# Takes notifications of one app out of Windows' list and says which are left (apps/desktop/src/old-notes.ts).
#
#   Seen  names of the ones to take out, with commas between them; none only asks.
# Prints one line, `left=<name>,<name>`, and ends. It shows nothing and changes no setting.
param([Parameter(Mandatory = $true)][string]$AppId, [string]$Seen = '')

$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
$history = [Windows.UI.Notifications.ToastNotificationManager]::History
$out = @($Seen -split ',' | Where-Object { $_ })
$left = New-Object System.Collections.Generic.List[string]
foreach ($one in $history.GetHistory($AppId)) {
  if ($out -contains $one.Tag) { $history.Remove($one.Tag, $one.Group, $AppId) } else { $left.Add($one.Tag) }
}
[Console]::Out.WriteLine('left=' + ($left -join ','))
