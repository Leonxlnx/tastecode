# Who signed a program, and what it says it is (apps/desktop/src/office-launcher.ts).
# Prints one line of JSON: the Authenticode status, the signer's subject and issuer, and the
# file's description and product name. A missing file or any error prints nothing and exits 1.
param([Parameter(Mandatory = $true)][string]$Path)

$ErrorActionPreference = 'Stop'
try {
  # From Windows PowerShell's own folder: a PSModulePath inherited from PowerShell 7 hides it.
  Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
  $item = Get-Item -LiteralPath $Path
  if ($item.PSIsContainer) { exit 1 }
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  $info = $item.VersionInfo
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{
        status      = [string]$signature.Status
        subject     = [string]$signature.SignerCertificate.Subject
        issuer      = [string]$signature.SignerCertificate.Issuer
        description = [string]$info.FileDescription
        product     = [string]$info.ProductName
      }))
  exit 0
} catch {
  exit 1
}
