<#
.SYNOPSIS
  One-time secure Gemini API key setup for BABYMONSTER on Windows 11.

.DESCRIPTION
  Prompts for your Gemini API key with masked input (-AsSecureString) and stores it
  in your Windows User environment variable (GEMINI_API_KEY).
  On first launch, BABYMONSTER automatically encrypts the key with Windows DPAPI
  (Electron safeStorage) into %APPDATA%\BABYMONSTER\secrets.enc.json.
  The key is never written to the project folder, never embedded in the .exe,
  and never displayed in the UI.
#>

$ErrorActionPreference = 'Stop'

Write-Host ''
Write-Host 'BABYMONSTER — One-Time Gemini API Key Setup (Windows 11)' -ForegroundColor White
Write-Host 'Your input is masked and will not be echoed or committed to source files.' -ForegroundColor Gray
Write-Host ''

$secureKey = Read-Host -Prompt 'Enter your Gemini API key' -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)

try {
  $plainKey = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr).Trim()
} finally {
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

if ([string]::IsNullOrWhiteSpace($plainKey) -or $plainKey.Length -lt 12) {
  Write-Error 'Invalid API key provided. No changes were made.'
  exit 1
}

[System.Environment]::SetEnvironmentVariable('GEMINI_API_KEY', $plainKey, 'User')
$plainKey = $null

Write-Host ''
Write-Host 'Success: GEMINI_API_KEY has been saved to your Windows User environment.' -ForegroundColor Green
Write-Host 'When BABYMONSTER launches, Electron safeStorage (Windows DPAPI) will automatically encrypt and persist it in %APPDATA%\BABYMONSTER\secrets.enc.json.' -ForegroundColor Gray
Write-Host ''
