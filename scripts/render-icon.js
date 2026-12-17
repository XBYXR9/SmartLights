// Renders build/icon.svg to build/icon.png and app/assets/icon.png (needs Playwright).
const path = require('path');
const fs = require('fs');
(async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
  const svg = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.svg'), 'utf8');
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  const buf = await page.locator('svg').screenshot({ omitBackground: true });
  fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.png'), buf);
  const small = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 0.25 });
  await small.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  fs.writeFileSync(path.join(__dirname, '..', 'app', 'assets', 'icon.png'), await small.locator('svg').screenshot({ omitBackground: true }));
  await browser.close();
  console.log('icon written');
})();
