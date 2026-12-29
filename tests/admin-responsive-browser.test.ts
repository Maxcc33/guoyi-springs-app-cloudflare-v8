import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { chromium, webkit, Browser, Page, expect as browserExpect } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import * as news from '../functions/api/cms/news';
import * as newsDetail from '../functions/api/cms/news/[id]';
import * as products from '../functions/api/cms/products';
import * as productDetail from '../functions/api/cms/products/[id]';
import * as banners from '../functions/api/cms/banners';

const enabled = process.env.RUN_BROWSER_TESTS === '1';
const engine = process.env.BROWSER_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const base = 'http://127.0.0.1:3000';

describe.skipIf(!enabled)(`Admin responsive browser acceptance (${engine})`, () => {
  let browser: Browser, db: SQLiteD1, env: any, token: string, contentId: number;
  beforeAll(async () => {
    db = new SQLiteD1(); db.migrate();
    env = { DB: db.asD1(), R2: fakeR2(), ADMIN_JWT_SECRET: 'mobile-test-only', CONTENT_SOURCE_ENCRYPTION_KEY: '44'.repeat(32), R2_PUBLIC_URL: 'https://media.example.com' };
    token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
    db.sqlite.prepare('INSERT INTO news(title_zh,summary_zh,content_zh,category_zh,published) VALUES(?,?,?,?,1)').run('移动端可编辑新闻', '用于本地测试的摘要。', '["合成正文。"]', '技术文章');
    db.sqlite.prepare('INSERT INTO news(title_zh,summary_zh,category_zh,published) VALUES(?,?,?,1)').run('移动端长标题_' + 'LongWordWithoutSpaces'.repeat(12), '很长的新闻摘要_' + 'LONG'.repeat(80), '客户案例');
    db.sqlite.prepare('INSERT INTO banners(title_zh,image,link,published) VALUES(?,?,?,1)').run('长轮播标题_' + 'banner'.repeat(80), 'https://media.example.com/banner.png', 'https://example.com/' + 'url'.repeat(100));
    const paragraphs = ['标题：移动端AI素材测试', '分类：技术文章', '摘要：合成摘要。', '正文：', '合成正文。', '英文标题：Synthetic mobile article', '英文摘要：Synthetic summary.', '英文正文：Synthetic body.'];
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
    const form = new FormData(); form.append('file', new File([zipSync({ 'word/document.xml': strToU8(xml) })], '移动端测试素材.docx'));
    const response = await handleAIContent(new Request('https://guoyisprings.com/api/admin/ai-content/import', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }), env);
    expect(response.status).toBe(200); contentId = (await response.json()).id;
    browser = engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  });
  afterAll(async () => { await browser?.close(); db?.close(); });

  async function attachHandlers(page: Page) {
    await page.route('**/api/**', async route => {
      const incoming = route.request();
      const request = new Request(incoming.url(), { method: incoming.method(), headers: incoming.headers(), body: ['GET', 'HEAD'].includes(incoming.method()) ? undefined : incoming.postDataBuffer() || undefined });
      const path = new URL(request.url).pathname;
      const context = { env, request, params: { id: path.split('/').pop() } } as never;
      let response: Response;
      if (path.startsWith('/api/admin/ai-content')) response = await handleAIContent(request, env);
      else if (path === '/api/cms/news') response = await (request.method === 'POST' ? news.onRequestPost(context) : news.onRequestGet(context));
      else if (/^\/api\/cms\/news\/\d+$/.test(path)) response = await (request.method === 'DELETE' ? newsDetail.onRequestDelete(context) : request.method === 'PUT' ? newsDetail.onRequestPut(context) : newsDetail.onRequestGet(context));
      else if (path === '/api/cms/products') response = await products.onRequestGet(context);
      else if (/^\/api\/cms\/products\/\d+$/.test(path)) response = await productDetail.onRequestGet(context);
      else if (path === '/api/cms/banners') response = await banners.onRequestGet(context);
      else response = Response.json({ list: [] });
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    });
    // Only API handlers above and the local Vite server are used; no live backend or paid AI.
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/')) return route.fallback();
      if (url.origin === base) return route.fallback();
      return route.abort();
    });
  }
  async function assertFits(page: Page, name: string) {
    await browserExpect(page.locator('#admin-main h1').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    const size = await page.evaluate(() => ({ width: window.innerWidth, scroll: document.documentElement.scrollWidth, body: document.body.scrollWidth, desktop: matchMedia('(min-width: 1024px)').matches }));
    const viewport = page.viewportSize()!.width;
    if (size.scroll > viewport + 1 || size.width > viewport + 1) {
      const overflowing = await page.locator('#admin-main').evaluate(root => [...root.querySelectorAll('*')].map(element => {
        const rect = element.getBoundingClientRect();
        return { tag: element.tagName, classes: element.getAttribute('class'), right: rect.right, width: rect.width, text: element.textContent?.slice(0, 80) };
      }).filter(element => element.right > window.innerWidth + 1));
      console.error('Overflow diagnostics', name, viewport, size, overflowing);
      await page.screenshot({ path: `artifacts/mobile-overflow-${engine}-${viewport}-${name.replace(/[^a-zA-Z0-9]/g, '-')}.png` });
    }
    expect(size.width, `${name}: mobile viewport must not auto-expand`).toBe(viewport);
    expect(size.scroll, `${name}: document overflow`).toBeLessThanOrEqual(viewport + 1);
    expect(size.body, `${name}: body overflow`).toBeLessThanOrEqual(viewport + 1);
    const box = await page.locator('#admin-main').boundingBox();
    expect(box, `${name}: main box`).not.toBeNull();
    expect(box!.x + box!.width, `${name}: main right`).toBeLessThanOrEqual(size.width + 1);
    expect(box!.x, `${name}: main left`).toBe(size.desktop ? 256 : 0);
    if (!size.desktop) {
      const sizes = await page.locator('#admin-main input:not([type="checkbox"]):not([type="radio"]), #admin-main textarea, #admin-main select').evaluateAll(elements => elements.map(element => Number.parseFloat(getComputedStyle(element).fontSize)));
      expect(sizes.every(fontSize => fontSize >= 16), `${name}: avoid iOS small-input zoom`).toBe(true);
    }
  }
  async function authenticatedPage(width: number, height = 844) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addInitScript(value => { localStorage.setItem('admin_token', value); localStorage.setItem('admin_username', 'admin'); }, token);
    const page = await context.newPage(); await attachHandlers(page); return { context, page };
  }

  async function openDrawer(page: Page) {
    await page.getByRole('button', { name: '打开导航菜单' }).click();
    const drawer = page.getByRole('dialog', { name: '后台导航菜单' });
    await browserExpect(drawer).toBeVisible();
    // Visibility alone is true even at the off-screen start of the slide animation.
    await browserExpect.poll(async () => Math.round((await drawer.boundingBox())?.x ?? -1000)).toBe(0);
    return drawer;
  }

  it.each([320, 375, 390, 430, 768, 1024, 1440])('fits all admin pages at %ipx and keeps navigation usable', async width => {
    const { context, page } = await authenticatedPage(width);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/admin'); await assertFits(page, 'dashboard');
    const label = await page.getByText('新闻文章', { exact: true }).boundingBox();
    expect(label!.height).toBeLessThanOrEqual(24);
    const desktop = await page.evaluate(() => matchMedia('(min-width: 1024px)').matches);
    if (!desktop) {
      await browserExpect(page.getByRole('button', { name: '打开导航菜单' })).toBeVisible();
      await browserExpect(page.getByRole('complementary', { name: '桌面后台侧栏' })).toBeHidden();
      const drawer = await openDrawer(page);
      const bounds = await drawer.boundingBox(); expect(bounds!.width).toBeLessThanOrEqual(width);
      await drawer.getByRole('link', { name: '新闻管理', exact: true }).click();
      await browserExpect(drawer).toHaveCount(0); await assertFits(page, 'news via drawer');
    } else {
      await browserExpect(page.getByRole('button', { name: '打开导航菜单' })).toBeHidden();
      await browserExpect(page.getByRole('complementary', { name: '桌面后台侧栏' })).toBeVisible();
    }
    for (const route of ['/admin/news', '/admin/news/new', '/admin/products', '/admin/products/new', '/admin/banners', '/admin/settings', '/admin/ai-content', '/admin/ai-content?tab=settings', `/admin/ai-content/${contentId}`]) {
      await page.goto(base + route); await assertFits(page, route);
      if (route === '/admin/banners') {
        await page.getByRole('button', { name: '添加轮播图', exact: true }).click();
        await assertFits(page, 'banner form');
      }
    }
    await page.getByPlaceholder('填写图片主题、风格、构图与禁止出现的元素').fill(`移动端${width}px可编辑的合成图片描述`);
    await page.getByRole('button', { name: '保存内容（重新审核）', exact: true }).click();
    await browserExpect(page.getByText(/保存成功。正文、封面/)).toBeVisible();
    await assertFits(page, 'AI detail after save');
    if (width === 390) {
      page.on('dialog', dialog => void dialog.accept());
      await page.goto(base + '/admin/news');
      await page.getByRole('link', { name: '移动端可编辑新闻', exact: true }).click();
      await page.getByPlaceholder('请输入中文标题', { exact: true }).fill('移动端编辑后新闻');
      await page.getByRole('button', { name: '保存文章', exact: true }).click();
      await browserExpect(page.getByRole('link', { name: '移动端编辑后新闻', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '删除：移动端编辑后新闻', exact: true }).click();
      await browserExpect(page.getByRole('link', { name: '移动端编辑后新闻', exact: true })).toHaveCount(0);
      await assertFits(page, 'mobile news CRUD');
    }
    await page.goto(base + '/admin');
    if (width === 390) await page.screenshot({ path: `artifacts/admin-mobile-dashboard-${engine}.png`, fullPage: true });
    if (!desktop) {
      await openDrawer(page);
      if (width === 390) await page.screenshot({ path: `artifacts/admin-mobile-navigation-${engine}.png` });
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await browserExpect(page.getByRole('dialog')).toHaveCount(0);
    }
    expect(errors).toEqual([]); await context.close();
  }, 180000);

  it('closes the drawer after rotation and logout clears authentication', async () => {
    const { context, page } = await authenticatedPage(390);
    await page.goto(base + '/admin');
    await openDrawer(page);
    await page.keyboard.press('Escape');
    await browserExpect(page.getByRole('dialog')).toHaveCount(0);
    await browserExpect(page.getByRole('button', { name: '打开导航菜单' })).toBeFocused();
    await openDrawer(page);
    await page.touchscreen.tap(382, 160);
    await browserExpect(page.getByRole('dialog')).toHaveCount(0);
    await openDrawer(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await browserExpect(page.getByRole('dialog')).toHaveCount(0);
    await assertFits(page, 'desktop after rotation');
    await page.setViewportSize({ width: 390, height: 480 });
    await openDrawer(page);
    await page.getByRole('dialog').getByRole('button', { name: '退出登录', exact: true }).click();
    await browserExpect(page).toHaveURL(base + '/admin/login');
    expect(await page.evaluate(() => localStorage.getItem('admin_token'))).toBeNull();
    await context.close();
  }, 60000);
});
