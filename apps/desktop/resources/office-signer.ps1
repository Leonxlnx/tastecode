# Who signed a program, and what it says it is (apps/desktop/src/office-launcher.ts).
# Prints one line of JSON: the Authenticode status, the signer's subject and issuer, and the
# file's description and product name, the subject's organization and the chain's root thumbprint. A missing file or any error prints nothing and exits 1.
param([Parameter(Mandatory = $true)][string]$Path)

$ErrorActionPreference = 'Stop'
try {
  # From Windows PowerShell's own folder: a PSModulePath inherited from PowerShell 7 hides it.
  Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
  $item = Get-Item -LiteralPath $Path
  if ($item.PSIsContainer) { exit 1 }
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  $info = $item.VersionInfo
  $cert = $signature.SignerCertificate
  $organization = ''
  $root = ''
  if ($cert) {
    # The subject's O= fields, parsed by Windows (one per line), and the chain's root certificate.
    $organization = (($cert.SubjectName.Format($true) -split "`r?`n" | Where-Object { $_ -like 'O=*' } | ForEach-Object { $_.Substring(2) }) -join '|')
    $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
    $null = $chain.Build($cert)
    if ($chain.ChainElements.Count -gt 0) { $root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate.Thumbprint }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{
        status      = [string]$signature.Status
        subject     = [string]$signature.SignerCertificate.Subject
        issuer      = [string]$signature.SignerCertificate.Issuer
        organization = [string]$organization
        root        = [string]$root
        description = [string]$info.FileDescription
        product     = [string]$info.ProductName
      }))
  exit 0
} catch {
  exit 1
}
