// Generates the Voice Flow brand mark: app icon, tray icons and the in-app logo.
import fs from 'node:fs';
import sharp from 'sharp';

fs.mkdirSync('build', { recursive: true });
fs.mkdirSync('src/renderer/public', { recursive: true });

const bars = [0.34, 0.62, 1, 0.74, 0.46]; // waveform heights

function mark({ size = 512, bg = '#17171C', fg1 = '#FFB35C', fg2 = '#FF5B2E', radius = 0.23, pad = 0.25 }) {
  const s = size;
  const inner = s * (1 - pad * 2);
  const gap = inner / bars.length;
  const w = gap * 0.56;
  const rects = bars
    .map((h, i) => {
      const bh = inner * h;
      const x = s * pad + i * gap + (gap - w) / 2;
      const y = (s - bh) / 2;
      return `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${bh.toFixed(2)}" rx="${(w / 2).toFixed(2)}" fill="url(#g)"/>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${fg1}"/><stop offset="1" stop-color="${fg2}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.85" cy="0.1" r="0.8">
      <stop offset="0" stop-color="${fg2}" stop-opacity="0.35"/><stop offset="1" stop-color="${fg2}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${s}" height="${s}" rx="${s * radius}" fill="${bg}"/>
  <rect width="${s}" height="${s}" rx="${s * radius}" fill="url(#glow)"/>
  ${rects}
</svg>`;
}

const logo = mark({});
fs.writeFileSync('src/renderer/public/logo.svg', logo);
await sharp(Buffer.from(mark({ size: 1024 }))).resize(512, 512).png().toFile('build/icon.png');
// Tray: tighter padding so the bars stay readable at 16 px.
await sharp(Buffer.from(mark({ size: 256, pad: 0.16, radius: 0.26 }))).resize(32, 32).png().toFile('build/tray.png');
await sharp(Buffer.from(mark({ size: 256, pad: 0.16, radius: 0.26, bg: '#FF5B2E', fg1: '#FFFFFF', fg2: '#FFE2D6' }))).resize(32, 32).png().toFile('build/tray-rec.png');
console.log('icons written');
