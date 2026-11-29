<#
  Rasterize app/icon.svg into Android launcher PNGs (legacy icon + adaptive foreground).
  Renders one 1024px master with local Edge/Chrome headless, then downscales with
  System.Drawing (HighQualityBicubic). No ImageMagick / Pillow / npm needed.

  NOTE: ASCII-only on purpose. PowerShell 5.1 reads .ps1 as ANSI on zh-CN systems,
  so non-ASCII literals break parsing.

  Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\make-icons.ps1
#>
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$here = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$svgRel = Join-Path $here '..\app\icon.svg'
if (-not (Test-Path $svgRel)) { throw "missing $svgRel" }
# must be absolute: [System.Uri] cannot turn a relative path into file://
$svgPath = (Resolve-Path $svgRel).Path

$browser = @(
  'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
  'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
  'C:\Program Files\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe'
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw 'no Edge/Chrome found, cannot rasterize SVG' }
Write-Host "browser: $browser"

$tmp = Join-Path $here '.icon-tmp'
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory $tmp -Force | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)

# adaptive foreground: drop the background rect, scale content to 66% (72dp safe zone inside 108dp)
$svg = Get-Content $svgPath -Raw
$inner = ($svg -replace '(?s)^.*?<svg[^>]*>', '') -replace '(?s)</svg>\s*$', ''
$inner = $inner -replace '(?s)<rect[^>]*?/>', ''
$fgSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">' +
         '<g transform="translate(256,256) scale(0.66) translate(-256,-256)">' + $inner + '</g></svg>'
$fgPath = Join-Path $tmp 'icon-fg.svg'
[System.IO.File]::WriteAllText($fgPath, $fgSvg, $utf8)

# Chromium headless refuses very small windows, so always render one big master
function Render-Master {
  param([string]$SvgFile, [string]$OutPath)
  $size = 1024
  $html = Join-Path $tmp ("wrap-" + [System.IO.Path]::GetFileNameWithoutExtension($SvgFile) + ".html")
  $uri = ([System.Uri]$SvgFile).AbsoluteUri
  $doc = '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;overflow:hidden;background:transparent}img{display:block;width:' +
         $size + 'px;height:' + $size + 'px}</style><img src="' + $uri + '">'
  [System.IO.File]::WriteAllText($html, $doc, $utf8)
  if (Test-Path $OutPath) { Remove-Item $OutPath -Force }
  $chromiumArgs = @(
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    "--user-data-dir=$tmp\ud",
    '--default-background-color=00000000', '--force-device-scale-factor=1',
    '--virtual-time-budget=2000',
    "--screenshot=$OutPath", "--window-size=$size,$size",
    ([System.Uri]$html).AbsoluteUri
  )
  # Run through cmd so Edge's stderr noise can never become a PowerShell terminating error
  $logFile = Join-Path $tmp 'browser.log'
  $cmdLine = '"' + $browser + '" ' + ($chromiumArgs -join ' ') + ' > "' + $logFile + '" 2>&1'
  cmd /c $cmdLine | Out-Null
  if (-not (Test-Path $OutPath)) {
    if (Test-Path $logFile) { Get-Content $logFile -Tail 20 | Write-Host }
    Write-Host ("cmd: " + $cmdLine)
    throw "render failed: $OutPath"
  }
}

function Resize-Png {
  param([string]$SrcPath, [int]$Size, [string]$OutPath)
  $img = [System.Drawing.Image]::FromFile($SrcPath)
  try {
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
      $g.Clear([System.Drawing.Color]::Transparent)
      $g.DrawImage($img, 0, 0, $Size, $Size)
    } finally { $g.Dispose() }
    if (Test-Path $OutPath) { Remove-Item $OutPath -Force }
    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
  } finally { $img.Dispose() }
}

$masterFull = Join-Path $tmp 'icon-full.png'
$masterFg = Join-Path $tmp 'icon-fg.png'
Write-Host 'rendering masters (1024px)...'
Render-Master -SvgFile $svgPath -OutPath $masterFull
Render-Master -SvgFile $fgPath -OutPath $masterFg

$density = [ordered]@{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
$fgDensity = [ordered]@{ 'mdpi' = 108; 'hdpi' = 162; 'xhdpi' = 216; 'xxhdpi' = 324; 'xxxhdpi' = 432 }

foreach ($k in $density.Keys) {
  $dir = Join-Path $here "app\src\main\res\mipmap-$k"
  New-Item -ItemType Directory $dir -Force | Out-Null
  Resize-Png -SrcPath $masterFull -Size $density[$k] -OutPath (Join-Path $dir 'ic_launcher.png')
  Resize-Png -SrcPath $masterFg -Size $fgDensity[$k] -OutPath (Join-Path $dir 'ic_launcher_foreground.png')
  Write-Host ("{0}: launcher {1}px, foreground {2}px" -f $k, $density[$k], $fgDensity[$k])
}

Remove-Item $tmp -Recurse -Force
Write-Host 'icons done'
