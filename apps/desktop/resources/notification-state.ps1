# Says what Windows does with one app's notifications now (apps/desktop/src/notification-state.ts).
#
# Prints one line, `focus=<0|1|2|?> setting=<n|?> banner=<0|1> urgent=<0|1|?>`, and ends:
#   focus    what holds of Do not disturb (focus assist): 0 off, 1 priority only, 2 alarms only.
#            Windows keeps it as a state of its shell (WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED),
#            which also knows the rules that turn it on by themselves: a game, a full screen, a
#            time of day. Nothing in the registry says all of these.
#   setting  Windows.UI.Notifications.NotificationSetting: 0 on, 1 off for this app, 2 off for
#            every app, 3 off by a policy, 4 off by the app itself. Windows may say what it was
#            until the next notification is sent, so the switches of its settings page count first.
#   banner   0 where its notifications go to the list without showing.
#   urgent   whether the person lets its urgent ones through Do not disturb; ? where Windows has
#            not asked yet, which it does with the first of them.
# It reads only. Nothing is compiled: the call into ntdll is put together in memory.
param([Parameter(Mandatory = $true)][string]$AppId)

$ErrorActionPreference = 'Stop'
$focus = '?'
$setting = '?'
$banner = 1
$urgent = '?'

try {
  $name = New-Object System.Reflection.AssemblyName('NotificationState')
  $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly($name, [System.Reflection.Emit.AssemblyBuilderAccess]::Run)
  $type = $assembly.DefineDynamicModule('NotificationState').DefineType('Native', 'Public,Class')
  $method = $type.DefinePInvokeMethod(
    'NtQueryWnfStateData', 'ntdll.dll', 'Public,Static,PinvokeImpl',
    [System.Reflection.CallingConventions]::Standard, [int],
    [Type[]]@([uint64].MakeByRefType(), [IntPtr], [IntPtr], [uint32].MakeByRefType(), [byte[]], [uint32].MakeByRefType()),
    [System.Runtime.InteropServices.CallingConvention]::Winapi,
    [System.Runtime.InteropServices.CharSet]::Auto)
  $method.SetImplementationFlags('PreserveSig')
  $native = $type.CreateType()
  [uint64]$state = 0x0D83063EA3BF1C75
  [uint32]$stamp = 0
  $data = New-Object byte[] 4
  [uint32]$size = 4
  $said = $native::NtQueryWnfStateData([ref]$state, [IntPtr]::Zero, [IntPtr]::Zero, [ref]$stamp, $data, [ref]$size)
  # Never set since Windows started: it is off.
  if ($said -eq 0) { $focus = if ($size -ge 4) { [BitConverter]::ToInt32($data, 0) } else { 0 } }
} catch {
}

try {
  [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  $setting = [int][Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId).Setting
} catch {
}

$user = 'HKCU:\Software\Microsoft\Windows\CurrentVersion'
try {
  $kept = Get-ItemProperty -LiteralPath "$user\Notifications\Settings\$AppId"
  if ($kept.PSObject.Properties['ShowBanner'] -and $kept.ShowBanner -eq 0) { $banner = 0 }
  if ($kept.PSObject.Properties['AllowUrgentNotifications']) { $urgent = [int]($kept.AllowUrgentNotifications -ne 0) }
  if ($kept.PSObject.Properties['Enabled'] -and $kept.Enabled -eq 0) { $setting = 1 }
} catch {
}

try {
  $all = Get-ItemProperty -LiteralPath "$user\PushNotifications"
  if ($all.PSObject.Properties['ToastEnabled'] -and $all.ToastEnabled -eq 0) { $setting = 2 }
} catch {
}

[Console]::Out.WriteLine("focus=$focus setting=$setting banner=$banner urgent=$urgent")
