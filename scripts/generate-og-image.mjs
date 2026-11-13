import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(new URL('./og/package.json', import.meta.url));
const { chromium } = require('playwright');

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'og-image.png');
const port = 4178;
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2'
};

const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, `http://127.0.0.1:${port}`).pathname);
    const relative = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^([/\\])+/, '');
    const filePath = join(root, relative);
    if (!filePath.startsWith(root) || !(await stat(filePath)).isFile()) throw new Error('Not found');
    response.writeHead(200, { 'Content-Type': mimeTypes[extname(filePath)] || 'application/octet-stream' });
    response.end(await readFile(filePath));
  } catch {
    response.writeHead(404);
    response.end('Not found');
  }
});

let browser;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (url.includes('/api/') || url.includes('accounts.google.com') || url.includes('googleapis.com')) {
      await route.abort();
      return;
    }
    await route.continue();
  });

  await page.goto(`http://127.0.0.1:${port}/index.html?og-preview=1`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark');
    document.body.classList.remove('lf-splashing');
    for (const id of ['startup-splash', 'auth-gate']) {
      const element = document.getElementById(id);
      if (element) element.style.setProperty('display', 'none', 'important');
    }
    const values = {
      'total-received': '₹ 48,500.00',
      'total-payments': '₹ 18,750.00',
      'total-balance': '₹ 29,750.00',
      'balance-subtext': 'Available balance',
      'received-card-title': 'Received (This Month)',
      'payments-card-title': 'Payments (This Month)'
    };
    for (const [id, value] of Object.entries(values)) {
      const element = document.getElementById(id);
      if (element) element.textContent = value;
    }
    const profile = document.querySelector('#profile-name, #active-profile-name, [data-profile-name]');
    if (profile) profile.textContent = 'Personal Profile';
    document.querySelectorAll('input, button, select').forEach(element => {
      if (element.closest('#app-header, #workspace-tabs-bar')) return;
      element.style.pointerEvents = 'none';
    });
    const branding = document.createElement('div');
    branding.innerHTML = `
      <div style="display:flex;align-items:center;gap:16px;">
        <img src="/icon-192.png" alt="" style="width:58px;height:58px;border-radius:17px;box-shadow:0 5px 16px #0002">
        <div><div style="font-size:30px;font-weight:800;letter-spacing:-1px;line-height:1.1">LedgerFlow</div>
        <div style="font-size:15px;font-weight:500;opacity:.86;margin-top:5px">Personal Accounting Made Simple</div></div>
      </div>
      <div style="margin-left:auto;font-size:13px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.8">Private · Secure · Synced</div>`;
    Object.assign(branding.style, {
      position: 'fixed', left: '0', right: '0', bottom: '0', height: '112px',
      boxSizing: 'border-box', padding: '20px 48px', display: 'flex', alignItems: 'center',
      color: '#fff', background: 'linear-gradient(105deg,#047857,#059669 62%,#10b981)',
      fontFamily: 'Plus Jakarta Sans,Arial,sans-serif', zIndex: '2147483647'
    });
    document.body.appendChild(branding);
    document.body.style.background = '#f1f5f9';
    document.body.style.overflow = 'hidden';
    document.querySelectorAll('[data-tilt]').forEach(element => element.style.transform = 'none');
  });
  await page.waitForTimeout(700);
  await page.screenshot({ path: output, type: 'png', clip: { x: 0, y: 0, width: 1200, height: 628 } });
  console.log(`Generated ${output}`);
} catch (error) {
  console.error('OG image generation failed:', error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
