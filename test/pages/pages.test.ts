/**
 * The website and the dashboard demo (docs/), opened in a real browser: on a phone
 * and a laptop, light and dark. Run with `npm run test:pages`; it uses the Chrome
 * on this machine, or the one CHROME_PATH points to.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

const DOCS = path.resolve(import.meta.dirname, '../../docs');
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
const TYPES: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', webp: 'image/webp', jpg: 'image/jpeg', svg: 'image/svg+xml', woff2: 'font/woff2', woff: 'font/woff' };

const APP = ['', '#/leads', '#/leads?view=board', '#/appointments', '#/conversations', '#/knowledge', '#/ai', '#/outbox', '#/settings/clinic', '#/settings/hours', '#/settings/plan', '#/settings/team'];
const PAGES = ['', 'privacy.html', 'terms.html', ...APP.map((r) => `app/${r}`)];
const VIEWS = [
  { name: 'phone, light', width: 390, height: 844, scheme: 'light' },
  { name: 'laptop, dark', width: 1440, height: 900, scheme: 'dark' },
] as const;

/** Runs in the page: what is too small to read or press, and anything wider than the screen. */
function measure() {
  const shown = (e: Element) => {
    const box = e.getBoundingClientRect();
    return box.width > 2 && box.height > 2 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[aria-hidden=true], [inert]');
  };
  const say = (e: Element) => `${e.tagName.toLowerCase()} "${(e.textContent!.trim() || e.getAttribute('aria-label') || '').slice(0, 30)}"`;
  const small = [...document.querySelectorAll('body *')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()) && shown(e) && parseFloat(getComputedStyle(e).fontSize) < 12);
  const inSentence = (e: Element) => e.tagName === 'A' && getComputedStyle(e).display === 'inline';
  const targets = innerWidth < 600 ? [...document.querySelectorAll('button, a[href], select, summary, textarea, input:not([type=checkbox], [type=radio], [type=range])')].filter((e) => shown(e) && !inSentence(e) && e.getBoundingClientRect().height < 40) : [];
  return { small: small.map(say), targets: targets.map(say), sideways: document.documentElement.scrollWidth - innerWidth };
}

describe('pages in a browser', { skip: !CHROME && !process.env.CI && 'no Chrome found: set CHROME_PATH' }, () => {
  let browser: Browser;
  let server: Server;
  let base = '';
  const missing: string[] = [];

  before(async () => {
    server = http.createServer((req, res) => {
      const name = decodeURIComponent(new URL(req.url!, 'http://x').pathname).replace(/\/$/, '/index.html');
      const file = path.join(DOCS, name);
      if (!file.startsWith(DOCS) || !fs.existsSync(file)) {
        missing.push(name);
        return res.writeHead(404).end();
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
  });
  after(async () => {
    await browser?.close();
    server?.close();
  });

  /** Open a page; anything it logs as an error lands in `errors`. */
  async function open(url: string, view: (typeof VIEWS)[number] = VIEWS[1], setup?: () => void) {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    // Web fonts may be out of reach on a test machine; the pages fall back to a system font.
    page.on('console', (m) => m.type() === 'error' && !m.location().url?.includes('fonts.g') && errors.push(m.text()));
    await page.setBypassCSP(true); // only so that axe can be added below
    await page.setViewport({ width: view.width, height: view.height, isMobile: view.width < 600, hasTouch: view.width < 600 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: view.scheme }]);
    // The test compiler wraps functions in this helper; the page has never heard of it.
    await page.evaluateOnNewDocument('globalThis.__name = (f) => f');
    if (setup) await page.evaluateOnNewDocument(setup);
    await page.goto(base + url, { waitUntil: 'load' });
    await page.waitForSelector('h1');
    await new Promise((r) => setTimeout(r, 900));
    return { page, errors };
  }

  const press = (page: Page, text: string, within = 'button, a') =>
    page.evaluate(
      (text, within) => {
        const el = [...document.querySelectorAll<HTMLElement>(within)].find((e) => e.textContent!.trim().startsWith(text));
        if (!el) throw new Error(`nothing says "${text}"`);
        el.click();
      },
      text,
      within
    );

  for (const view of VIEWS) {
    it(`reads, fits and passes the accessibility check everywhere (${view.name})`, async () => {
      for (const url of PAGES) {
        const { page, errors } = await open(url, view);
        const where = `/${url} on a ${view.name}`;
        assert.deepEqual(errors, [], where);
        assert.deepEqual(await page.evaluate(measure), { small: [], targets: [], sideways: 0 }, where);
        await page.evaluate(AXE);
        const faults = await page.evaluate(async () => {
          const axe = (window as unknown as { axe: { run(d: Document, o: object): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
          const { violations } = await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] });
          return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3)}`);
        });
        assert.deepEqual(faults, [], where);
        await page.close();
      }
      assert.deepEqual(missing, []);
    });
  }

  it('answers in the chat on the home page and shows the lead it made', async () => {
    const { page, errors } = await open('');
    await page.evaluate(() => document.getElementById('try')!.scrollIntoView());
    await page.waitForSelector('#lf-demo-chat textarea');
    await page.type('#lf-demo-chat textarea', 'How much are porcelain veneers? My email is nina@example.com');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /\$950/.test(document.getElementById('lf-demo-chat')!.textContent!), { timeout: 10_000 });
    await page.waitForFunction(() => /nina@example\.com/.test(document.querySelector('.lfd-panel')?.textContent ?? ''), { timeout: 10_000 });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('still shows the clinic at night when the browser has no 3D', async () => {
    const { page, errors } = await open('', VIEWS[0], () => {
      HTMLCanvasElement.prototype.getContext = () => null;
    });
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.night-view img')!).opacity), '1');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('adds a lead in the dashboard demo and shows it in the list', async () => {
    const { page, errors } = await open('app/#/leads');
    await press(page, 'Add lead');
    await page.waitForSelector('[role=dialog] input');
    await page.type('[role=dialog] input', 'Zelda Findme');
    await press(page, 'Add lead', '[role=dialog] button');
    await page.waitForFunction(() => /Zelda Findme/.test(document.querySelector('main')!.textContent!), { timeout: 5_000 });
    assert.deepEqual(errors, []);
    await page.close();
  });
});
