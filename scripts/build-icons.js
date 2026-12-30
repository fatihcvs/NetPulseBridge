'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SOURCE_PNG = path.join(PROJECT_ROOT, 'assets', 'logo-source.png');
const OUT_256 = path.join(PROJECT_ROOT, 'assets', 'logo-256.png');
const RENDERER_LOGO = path.join(PROJECT_ROOT, 'src', 'renderer', 'assets', 'logo.png');
const OUT_ICO = path.join(PROJECT_ROOT, 'assets', 'icon.ico');
const TMP_DIR = path.join(PROJECT_ROOT, 'data', '_icon_tmp');

const ICO_SIZES = [16, 32, 48, 64, 128, 256];
const ANDROID_MIPMAPS = [
  { dir: 'mipmap-mdpi', size: 48 },
  { dir: 'mipmap-hdpi', size: 72 },
  { dir: 'mipmap-xhdpi', size: 96 },
  { dir: 'mipmap-xxhdpi', size: 144 },
  { dir: 'mipmap-xxxhdpi', size: 192 }
];

function renderRoundedPng(src, dst, size) {
  const psScript = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile('${src.replace(/'/g, "''")}')
$size = ${size}
$bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)

# Rounded squircle clip mask (~20% corner radius)
$r = [float]($size * 0.20)
$d = $r * 2
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddArc(0, 0, $d, $d, 180, 90)
$path.AddArc($size - $d, 0, $d, $d, 270, 90)
$path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
$path.AddArc(0, $size - $d, $d, $d, 90, 90)
$path.CloseFigure()
$g.SetClip($path)

# Center-crop source to square
$minDim = [Math]::Min($src.Width, $src.Height)
$cropX = ($src.Width - $minDim) / 2
$cropY = ($src.Height - $minDim) / 2
$srcRect = New-Object System.Drawing.Rectangle($cropX, $cropY, $minDim, $minDim)
$dstRect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
$g.DrawImage($src, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)

$g.Dispose()
$src.Dispose()
$bmp.Save('${dst.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { windowsHide: true });
}

/**
 * Multi-resolution Windows ICO binary packer using embedded PNG frames.
 */
function buildIcoFromPngs(frames) {
  const headerSize = 6;
  const entrySize = 16;
  const dirSize = headerSize + frames.length * entrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (icon)
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = dirSize;
  for (const frame of frames) {
    const entry = Buffer.alloc(entrySize);
    entry[0] = frame.size >= 256 ? 0 : frame.size; // 0 represents 256
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0; // palette count
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bit count
    entry.writeUInt32LE(frame.buffer.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += frame.buffer.length;
  }

  return Buffer.concat([header, ...entries, ...frames.map((f) => f.buffer)]);
}

function main() {
  if (!fs.existsSync(SOURCE_PNG)) {
    throw new Error(`Kaynak logo bulunamadı: ${SOURCE_PNG}`);
  }
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(RENDERER_LOGO), { recursive: true });

  const frames = [];
  for (const size of ICO_SIZES) {
    const outPath = path.join(TMP_DIR, `icon-${size}.png`);
    renderRoundedPng(SOURCE_PNG, outPath, size);
    const buffer = fs.readFileSync(outPath);
    frames.push({ size, buffer });
    if (size === 256) {
      fs.writeFileSync(OUT_256, buffer);
      fs.writeFileSync(RENDERER_LOGO, buffer);
    }
  }

  const icoBuf = buildIcoFromPngs(frames);
  fs.writeFileSync(OUT_ICO, icoBuf);
  console.log(`ICO created: ${OUT_ICO} (${icoBuf.length} bytes, sizes: ${ICO_SIZES.join(',')})`);

  const androidResRoot = path.join(PROJECT_ROOT, 'android', 'app', 'src', 'main', 'res');
  for (const mm of ANDROID_MIPMAPS) {
    const dir = path.join(androidResRoot, mm.dir);
    fs.mkdirSync(dir, { recursive: true });
    const dst = path.join(dir, 'ic_launcher.png');
    renderRoundedPng(SOURCE_PNG, dst, mm.size);
    console.log(`Android mipmap created: ${mm.dir}/ic_launcher.png (${mm.size}px)`);
  }

  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}

main();
