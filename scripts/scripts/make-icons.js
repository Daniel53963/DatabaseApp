// Draws the Datrix icon from code and exports every size we need. Needs Playwright (dev only).
// Run: node scripts/make-icons.js
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const glyph = fs.readFileSync(path.join(root, 'design', 'glyph.svgfrag'), 'utf8');
const defs = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4658FF"/><stop offset="1" stop-color="#1B25A8"/></linearGradient></defs>`;
const wrap = (inner, size = 1024) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">${defs}${inner}</svg>`;
// Square, full-bleed (Android masks and rounds it) and a rounded version for the web.
const square = wrap(`<rect width="1024" height="1024" fill="url(#g)"/>${glyph}`);
const rounded = wrap(`<rect width="1024" height="1024" rx="228" fill="url(#g)"/>${glyph}`);
const background = wrap('<rect width="1024" height="1024" fill="url(#g)"/>');
// Android adaptive icons only show the middle ~66%, so the glyph is drawn smaller for them.
const foreground = wrap(`<g transform="translate(512 512) scale(0.86) translate(-540 -512)">${glyph}</g>`);

const jobs = [
  [square, 1024, 'mobile/assets/icon-only.png', false],
  [foreground, 1024, 'mobile/assets/icon-foreground.png', true],
  [background, 1024, 'mobile/assets/icon-background.png', false],
  [rounded, 512, 'web/icon-512.png', true],
  [rounded, 192, 'web/icon-192.png', true],
  [square, 180, 'web/apple-touch-icon.png', false],
];

(async () => {
  fs.writeFileSync(path.join(root, 'web/favicon.svg'), rounded.replace(/ width="1024" height="1024"/, ''));
  fs.writeFileSync(path.join(root, 'design/datrix-icon.svg'), rounded);
  const browser = await chromium.launch();
  for (const [svg, size, out, transparent] of jobs) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await page.screenshot({ path: path.join(root, out), omitBackground: transparent });
    await page.close();
  }
  await browser.close();
  console.log('icons written');
})();
