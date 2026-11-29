<#
  dsh-memo Android build script.
  ASCII-only on purpose: PowerShell 5.1 reads .ps1 as ANSI on zh-CN systems.

  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File .\make-apk.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File .\make-apk.ps1 -Debug
  Output: android\dist\dsh-memo-<versionName>.apk
#>
param(
  [switch]$DebugBuild,
  [switch]$NoIcons
)
$ErrorActionPreference = 'Stop'
$here = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
Push-Location $here
try {
  # 1) icons (first run, or after icon.svg changes)
  if (-not $NoIcons -and -not (Test-Path 'app\src\main\res\mipmap-xxxhdpi\ic_launcher.png')) {
    Write-Host '== generating icons =='
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'make-icons.ps1')
  }

  # 2) Android SDK
  $sdk = $env:ANDROID_HOME
  if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
  if (-not $sdk) {
    foreach ($c in @("$env:LOCALAPPDATA\Android\Sdk", "$env:USERPROFILE\AppData\Local\Android\Sdk", 'C:\Android\Sdk')) {
      if (Test-Path $c) { $sdk = $c; break }
    }
  }
  if (-not $sdk) { throw 'Android SDK not found: set ANDROID_HOME, or open this project in Android Studio once' }
  Write-Host "sdk: $sdk"
  $escaped = $sdk -replace '\\', '\\'
  Set-Content -LiteralPath 'local.properties' -Value ("sdk.dir=" + $escaped) -Encoding ASCII

  # 3) JDK
  $java = Get-Command java -ErrorAction SilentlyContinue
  if (-not $java) { throw 'java not found: install JDK 17, or just use Android Studio (bundles its own JDK)' }
  # java -version writes to stderr; with ErrorActionPreference=Stop PS 5.1 would abort here
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $javaVer = (& java -version 2>&1 | Select-Object -First 1)
  $ErrorActionPreference = $prevEap
  Write-Host "java: $javaVer"

  # 4) Gradle: PATH first, else reuse the distribution Android Studio already downloaded
  $gradleCmd = $null
  $g = Get-Command gradle -ErrorAction SilentlyContinue
  if ($g) { $gradleCmd = $g.Source }
  else {
    $cand = Get-ChildItem "$env:USERPROFILE\.gradle\wrapper\dists" -Recurse -Filter 'gradle.bat' -ErrorAction SilentlyContinue |
            Sort-Object FullName -Descending | Select-Object -First 1
    if ($cand) { $gradleCmd = $cand.FullName }
  }
  if (-not $gradleCmd) { throw 'Gradle not found: open the project in Android Studio once (it downloads Gradle), or install Gradle 8.7' }
  Write-Host "gradle: $gradleCmd"

  # 5) build
  $task = if ($DebugBuild) { 'assembleDebug' } else { 'assembleRelease' }
  & $gradleCmd $task --console=plain
  if ($LASTEXITCODE -ne 0) { throw "gradle $task failed (exit $LASTEXITCODE)" }

  # 6) collect artifact
  $variant = if ($DebugBuild) { 'debug' } else { 'release' }
  $apk = Get-ChildItem "app\build\outputs\apk\$variant" -Filter '*.apk' -ErrorAction SilentlyContinue |
         Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $apk) { throw 'no APK produced' }
  $dist = Join-Path $here 'dist'
  New-Item -ItemType Directory $dist -Force | Out-Null
  $ver = (Select-String -Path 'app\build.gradle.kts' -Pattern 'versionName\s*=\s*"([^"]+)"').Matches[0].Groups[1].Value
  $suffix = if ($DebugBuild) { '-debug' } else { '' }
  $out = Join-Path $dist ("dsh-memo-$ver$suffix.apk")
  Copy-Item $apk.FullName $out -Force
  $mb = [math]::Round((Get-Item $out).Length / 1MB, 2)
  Write-Host ""
  Write-Host ("OK -> {0}  ({1} MB)" -f $out, $mb) -ForegroundColor Green

  # 7) sanity: the web assets must actually be inside the APK (assets.srcDirs points outside the module)
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($out)
  try {
    $names = $zip.Entries | ForEach-Object { $_.FullName }
    $assetCount = ($names | Where-Object { $_ -like 'assets/*' }).Count
    $hasIndex = ($names | Where-Object { $_ -eq 'assets/index.html' }).Count -gt 0
    Write-Host ("assets: {0} entries, assets/index.html={1}" -f $assetCount, $hasIndex)
    if (-not $hasIndex) {
      Write-Host 'WARNING: assets/index.html missing -> assets.srcDirs did not pick up ../../app' -ForegroundColor Yellow
    }
  } finally { $zip.Dispose() }

  Write-Host 'install: adb install -r "<the path above>"'
}
finally { Pop-Location }
