Add-Type -AssemblyName System.Drawing

$width = 460
$height = 140
$bmp = New-Object System.Drawing.Bitmap $width, $height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::Transparent)

# Fonts available
$font = New-Object System.Drawing.Font "Segoe UI", 64, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 20, 20, 35))
$accentBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 124, 58, 237))

# Draw node thread icon
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 124, 58, 237)), 6
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round

# Draw nodes and connecting line
$g.DrawLine($pen, 30, 70, 75, 70)
$g.FillEllipse($accentBrush, 14, 55, 30, 30)
$g.FillEllipse($brush, 65, 58, 24, 24)
$g.FillEllipse([System.Drawing.Brushes]::White, 22, 63, 14, 14)

# Draw "Sutra" text
$g.DrawString("Sutra", $font, $brush, 105, 30)

$target = "public/logo.png"
$bmp.Save((Resolve-Path .).Path + "\public\logo.png", [System.Drawing.Imaging.ImageFormat]::Png)

$g.Dispose()
$bmp.Dispose()
Write-Host "Logo generated successfully"
