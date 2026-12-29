import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { chromium, Browser, expect as browserExpect } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import * as news from '../functions/api/cms/news';
import * as detail from '../functions/api/cms/news/[id]';

const enabled = process.env.RUN_BROWSER_TESTS === '1';
describe.skipIf(!enabled)('News management and image generation browser acceptance', () => {
  let browser: Browser, db: SQLiteD1, env: any, token: string;
  beforeAll(async () => {
    db = new SQLiteD1(); db.migrate();
    env = { DB: db.asD1(), R2: fakeR2(), ADMIN_JWT_SECRET: 'news-browser-test-only', CONTENT_SOURCE_ENCRYPTION_KEY: '33'.repeat(32), R2_PUBLIC_URL: 'https://media.example.com' };
    token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
    browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => { await browser?.close(); db?.close(); });
  const api = (id: number, action: string, version: number, extra = {}) => handleAIContent(new Request(`https://guoyisprings.com/api/admin/ai-content/${id}/action`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, version, ...extra }) }), env);

  it('keeps ordinary editing, makes AI editing reachable, generates an R2 image, and deletes without losing originals', async () => {
    db.sqlite.prepare('INSERT INTO news(title_zh,category_zh,content_zh,published) VALUES(?,?,?,1)').run('普通浏览器旧文章', '技术文章', '["普通测试正文。"]');
    const lines = ['标题：AI新闻入口测试', '分类：技术文章', '摘要：合成摘要。', '正文：', '合成正文。', '英文标题：Synthetic managed news', '英文摘要：Synthetic summary.', '英文正文：Synthetic content.'];
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
    const form = new FormData(); form.append('file', new File([zipSync({ 'word/document.xml': strToU8(xml) })], '入口测试.docx'));
    const imported = await handleAIContent(new Request('https://guoyisprings.com/api/admin/ai-content/import', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }), env);
    expect(imported.status).toBe(200);
    const id = (await imported.json()).id;
    expect((await api(id, 'submit_review', 1)).status).toBe(200);
    expect((await api(id, 'approve', 1, { acknowledge_warnings: true })).status).toBe(200);
    expect((await api(id, 'publish_now', 1)).status).toBe(200);
    const newsId = db.sqlite.prepare('SELECT news_id FROM ai_contents WHERE id=?').get(id)?.news_id;
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => void dialog.accept());
    await page.addInitScript(value => localStorage.setItem('admin_token', value), token);
    await page.route('**/api/**', async route => {
      const incoming = route.request();
      const request = new Request(incoming.url(), { method: incoming.method(), headers: incoming.headers(), body: ['GET', 'HEAD'].includes(incoming.method()) ? undefined : incoming.postDataBuffer() || undefined });
      const path = new URL(request.url).pathname;
      const context = { env, request, params: { id: path.split('/').pop() } } as never;
      let response: Response;
      if (path.startsWith('/api/admin/ai-content')) response = await handleAIContent(request, env);
      else if (path === '/api/cms/news') response = await news.onRequestGet(context);
      else if (/^\/api\/cms\/news\/\d+$/.test(path)) response = await (request.method === 'DELETE' ? detail.onRequestDelete(context) : request.method === 'PUT' ? detail.onRequestPut(context) : detail.onRequestGet(context));
      else response = Response.json({ list: [] });
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    });
    // Keep this acceptance test hermetic like the responsive/image suites:
    // third-party assets must neither delay page load nor reach a live service.
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/') || url.origin === 'http://127.0.0.1:3000') return route.fallback();
      return route.abort();
    });
    await page.goto('http://127.0.0.1:3000/admin/news');
    await page.getByRole('link', { name: '普通浏览器旧文章', exact: true }).click();
    await browserExpect(page.getByRole('heading', { name: '编辑文章', exact: true })).toBeVisible();
    await page.getByPlaceholder('请输入中文标题', { exact: true }).fill('修订普通浏览器文章');
    await page.getByRole('button', { name: '保存文章', exact: true }).click();
    await browserExpect(page.getByRole('link', { name: '修订普通浏览器文章', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '删除：修订普通浏览器文章', exact: true }).click();
    await browserExpect(page.getByRole('link', { name: '修订普通浏览器文章', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'AI新闻入口测试', exact: true }).click();
    await browserExpect(page.getByRole('heading', { name: `AI素材详情 #${id}`, exact: true })).toBeVisible();
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toBeDisabled();
    await page.getByRole('link', { name: '配置AI图片服务', exact: true }).click();
    await browserExpect(page.getByText(/^图片服务：未配置：/)).toContainText('AI_IMAGE_API_KEY');
    await page.goto(`http://127.0.0.1:3000/admin/ai-content/${id}`);
    await page.getByRole('button', { name: '撤回并编辑', exact: true }).click();
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toBeEnabled();
    await page.getByLabel('中文标题', { exact: true }).fill('修订AI新闻入口测试');
    await page.getByLabel('英文标题', { exact: true }).fill('Revised synthetic managed news');
    await page.getByPlaceholder('填写图片主题、风格、构图与禁止出现的元素').fill('合成弹簧示意图，不是企业实拍');
    await page.getByRole('button', { name: '保存内容（重新审核）', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v3 · 审核版本 无')).toBeVisible();
    env.AI_IMAGE_API_KEY = 'synthetic-image-key'; env.AI_IMAGE_MODEL = 'synthetic-image-model'; env.AI_IMAGE_BASE_URL = 'https://ai.example.com/v1';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAADCAIAAACUFu5WAAAAC0lEQVR4nGNgQAYAABUAAfO9S78AAAAASUVORK5CYII=';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: png }] }));
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v4 · 审核版本 无')).toBeVisible();
    const image = db.sqlite.prepare('SELECT url,r2_key FROM ai_images WHERE content_id=?').get(id)!;
    expect(env.R2.objects.has(image.r2_key)).toBe(true);
    expect(db.sqlite.prepare('SELECT image FROM ai_contents WHERE id=?').get(id)?.image).toBe(image.url);
    await page.getByRole('button', { name: '提交审核', exact: true }).click();
    await page.getByRole('checkbox', { name: /我已人工核对当前版本/ }).check();
    await page.getByRole('button', { name: '审核通过', exact: true }).click();
    await page.getByRole('button', { name: '已审核 · 立即发布', exact: true }).click();
    await browserExpect(page.getByRole('link', { name: '查看英文版', exact: true })).toBeVisible();
    expect(db.sqlite.prepare('SELECT news_id FROM ai_contents WHERE id=?').get(id)?.news_id).toBe(newsId);
    await page.goto('http://127.0.0.1:3000/admin/news');
    await page.getByRole('button', { name: '删除：修订AI新闻入口测试', exact: true }).click();
    await browserExpect(page.getByRole('link', { name: '修订AI新闻入口测试', exact: true })).toHaveCount(0);
    expect(db.sqlite.prepare('SELECT status FROM ai_contents WHERE id=?').get(id)?.status).toBe('archived');
    expect(db.sqlite.prepare('SELECT published FROM news WHERE id=?').get(newsId)?.published).toBe(0);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM content_sources').get()?.n).toBe(1);
    expect(env.R2.objects.has(image.r2_key)).toBe(true);
    for (const origin of ['https://guoyisprings.com', 'https://guoyisprings.cn']) {
      const response = await detail.onRequestGet({ env, request: new Request(`https://guoyisprings.com/api/cms/news/${newsId}`, { headers: { Origin: origin } }), params: { id: String(newsId) } } as never);
      expect(response.status).toBe(404);
    }
    expect(errors).toEqual([]);
    await page.close();
  }, 180000);
});
