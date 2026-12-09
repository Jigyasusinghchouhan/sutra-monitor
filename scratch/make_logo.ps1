Add-Type -AssemblyName System.Drawing

$fontStyle = [System.Drawing.FontStyle]::Bold
$unit = [System.Drawing.GraphicsUnit]::Pixel
$font = [System.Drawing.Font]::new("Segoe UI", 68, $fontStyle, $unit)

$w = 210
$h = 90

$bmp = [System.Drawing.Bitmap]::new($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::Transparent)

# Colors
$darkInk = [System.Drawing.Color]::FromArgb(255, 17, 24, 39)
$inkBrush = [System.Drawing.SolidBrush]::new($darkInk)

# Draw "Sutra" text cleanly
$g.DrawString("Sutra", $font, $inkBrush, 0, 0)

$baseDir = (Get-Location).Path
$logoPath = Join-Path $baseDir "public\logo.png"
$bmp.Save($logoPath, [System.Drawing.Imaging.ImageFormat]::Png)

$g.Dispose()
$bmp.Dispose()
$inkBrush.Dispose()
$font.Dispose()

# Now icon.png (64x64) - connected nodes hub
$accentColor = [System.Drawing.Color]::FromArgb(255, 124, 58, 237)
$iconBmp = [System.Drawing.Bitmap]::new(64, 64)
$ig = [System.Drawing.Graphics]::FromImage($iconBmp)
$ig.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$ig.Clear([System.Drawing.Color]::Transparent)

$ipen = [System.Drawing.Pen]::new($accentColor, 4.5)
$ig.DrawEllipse($ipen, 6, 6, 52, 52)
$ig.DrawLine($ipen, 16, 32, 48, 32)
$ig.DrawLine($ipen, 32, 16, 32, 48)

$iAccentBrush = [System.Drawing.SolidBrush]::new($accentColor)
$iWhiteBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::White)

$ig.FillEllipse($iAccentBrush, 12, 28, 8, 8)
$ig.FillEllipse($iAccentBrush, 44, 28, 8, 8)
$ig.FillEllipse($iAccentBrush, 28, 12, 8, 8)
$ig.FillEllipse($iAccentBrush, 28, 44, 8, 8)

$ig.FillEllipse($iAccentBrush, 25, 25, 14, 14)
$ig.FillEllipse($iWhiteBrush, 28, 28, 8, 8)

$publicIconPath = Join-Path $baseDir "public\icon.png"
$appIconPath = Join-Path $baseDir "src\app\icon.png"
$iconBmp.Save($publicIconPath, [System.Drawing.Imaging.ImageFormat]::Png)
$iconBmp.Save($appIconPath, [System.Drawing.Imaging.ImageFormat]::Png)

$ig.Dispose()
$iconBmp.Dispose()
$ipen.Dispose()
$iAccentBrush.Dispose()
$iWhiteBrush.Dispose()

Write-Host "Generated clean Sutra wordmark and icons!"
