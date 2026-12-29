import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chromium, webkit, Browser, Page, expect as browserExpect } from '@playwright/test';
import { createServer, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import * as upload from '../functions/api/admin/upload';

const enabled = process.env.RUN_BROWSER_TESTS === '1';
const engine = process.env.BROWSER_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const base = 'http://127.0.0.1:3000';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';

describe.skipIf(!enabled)(`ChatGPT and API image workflow browser acceptance (${engine})`, () => {
  let browser: Browser, db: SQLiteD1, env: any, token: string, contentId: number;
  let server: Server, bridge: string;
  beforeAll(async () => {
    // WebKit postDataBuffer omits file binary. Receive the actual native upload
    // over loopback instead of reconstructing payloads or mocking upload success.
    server = createServer(async (incoming, outgoing) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        }
        const method = incoming.method || 'GET';
        const request = new Request(`${base}${incoming.url}`, { method, headers, body: ['GET', 'HEAD'].includes(method) ? undefined : Buffer.concat(chunks) });
        const path = new URL(request.url).pathname;
        const response = method === 'OPTIONS' ? new Response(null, { status: 204 })
          : path.startsWith('/api/admin/ai-content') ? await handleAIContent(request, env)
          : path === '/api/admin/upload' ? await upload.onRequestPost({ env, request } as never)
          : Response.json({ list: [] });
        outgoing.statusCode = response.status;
        response.headers.forEach((value, key) => outgoing.setHeader(key, value));
        // Loopback bridge only; production CORS configuration stays untouched.
        outgoing.setHeader('Access-Control-Allow-Origin', base);
        outgoing.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        outgoing.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch (error) {
        outgoing.statusCode = 500;
        outgoing.setHeader('Content-Type', 'application/json');
        outgoing.end(JSON.stringify({ error: error instanceof Error ? error.message : 'local bridge failed' }));
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    bridge = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  });
  beforeEach(async () => {
    db = new SQLiteD1(); db.migrate();
    env = { DB: db.asD1(), R2: fakeR2(), ADMIN_JWT_SECRET: 'image-browser-test-only', R2_PUBLIC_URL: 'https://media.example.com' };
    token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
    db.sqlite.prepare(`INSERT INTO ai_contents(title_zh,title_en,summary_zh,summary_en,content_zh,content_en,category_zh,category_en,image_prompt,status)
      VALUES(?,?,?,?,?,?,?,?,?,'draft')`).run('不锈钢弹簧配图测试', 'Synthetic spring article', '合成摘要，不用于生产。', 'Synthetic summary.', '弹簧结构与选型的合成技术资料。', 'Synthetic spring technical content.', '技术文章', 'Technical Article', '合成弹簧概念图，不是企业实拍');
    contentId = Number((db.sqlite.prepare('SELECT id FROM ai_contents').get() as any).id);
  });
  afterEach(() => { vi.restoreAllMocks(); db?.close(); });
  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); });
  });

  const action = (name: string, version: number, extra = {}) => handleAIContent(new Request(`https://guoyisprings.com/api/admin/ai-content/${contentId}/action`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: name, version, ...extra }) }), env);
  async function pageFor(width = 390) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 1024, hasTouch: width < 1024, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('admin_token', value), token);
    const page = await context.newPage();
    page.on('dialog', dialog => void dialog.accept());
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      await route.continue({ url: `${bridge}${url.pathname}${url.search}` });
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/') || url.origin === base || url.origin === bridge) return route.fallback();
      return route.abort();
    });
    return { context, page };
  }
  async function openDetail(page: Page) {
    await page.goto(`${base}/admin/ai-content/${contentId}`);
    await browserExpect(page.getByRole('heading', { name: `AI素材详情 #${contentId}`, exact: true })).toBeVisible();
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toBeEnabled();
  }
  async function assertFits(page: Page) {
    const widths = await page.evaluate(() => ({ actual: innerWidth, doc: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
    expect(widths.actual).toBe(page.viewportSize()!.width);
    expect(widths.doc).toBeLessThanOrEqual(widths.actual + 1);
    expect(widths.body).toBeLessThanOrEqual(widths.actual + 1);
  }

  it('creates a local prompt, uploads a ChatGPT image without an API key, and invalidates review only when choosing a cover', async () => {
    const { context, page } = await pageFor();
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await openDetail(page);
    await page.getByRole('button', { name: '生成配图提示词', exact: true }).click();
    const prompt = await page.getByPlaceholder('填写图片主题、风格、构图与禁止出现的元素').inputValue();
    expect(prompt).toContain('不锈钢弹簧'); expect(prompt).toContain('概念'); expect(prompt.length).toBeLessThanOrEqual(4000);
    await page.getByRole('button', { name: '保存内容（重新审核）', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 无')).toBeVisible();
    expect((await action('submit_review', 2)).status).toBe(200);
    expect((await action('approve', 2, { acknowledge_warnings: true })).status).toBe(200);
    expect((await action('schedule', 2, { scheduled_at: new Date(Date.now() + 86400000).toISOString() })).status).toBe(200);
    await page.reload();
    await page.getByLabel('上传配图文件', { exact: true }).setInputFiles({ name: 'ChatGPT-spring.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.getByRole('button', { name: '上传并加入图片库', exact: true }).click();
    try { await browserExpect(page.getByRole('button', { name: '选择为封面', exact: true })).toHaveCount(1); }
    catch (error) {
      console.error('Manual upload diagnostics', { engine, alert: await page.getByRole('alert').allTextContents(), status: await page.getByRole('status').allTextContents(), images: db.sqlite.prepare('SELECT * FROM ai_images').all(), r2: [...env.R2.objects.entries()].map(([key, bytes]: [string, Uint8Array]) => ({ key, size: bytes.length, header: [...bytes.slice(0, 12)] })) });
      throw error;
    }
    let row: any = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(contentId);
    expect(row.status).toBe('scheduled'); expect(row.version).toBe(2); expect(row.reviewed_version).toBe(2); expect(row.image).toBe('');
    const image: any = db.sqlite.prepare('SELECT * FROM ai_images WHERE content_id=?').get(contentId);
    expect(env.R2.objects.has(image.r2_key)).toBe(true);
    expect(image.prompt).toContain('chatgpt_manual');
    await page.getByRole('button', { name: '选择为封面', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v3 · 审核版本 无')).toBeVisible();
    row = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(contentId);
    expect(row.status).toBe('draft'); expect(row.image).toBe(image.url); expect(row.scheduled_at).toBeNull();
    expect(db.sqlite.prepare('SELECT status FROM ai_schedules WHERE content_id=?').get(contentId)?.status).toBe('cancelled');
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_images WHERE content_id=?').get(contentId)?.n).toBe(1);
    await assertFits(page);
    await page.screenshot({ path: `artifacts/chatgpt-workflow-${engine}.png`, fullPage: true });
    expect(errors).toEqual([]); await context.close();
  }, 120000);

  it('preserves visible prompt text when clipboard copying is denied and never opens or submits ChatGPT automatically', async () => {
    const { context, page } = await pageFor(320);
    await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('clipboard denied'); } } }));
    await openDetail(page);
    const before = await page.getByPlaceholder('填写图片主题、风格、构图与禁止出现的元素').inputValue();
    await page.getByRole('button', { name: '复制Prompt', exact: true }).click();
    await browserExpect(page.getByRole('alert')).toContainText('手工复制');
    expect(await page.getByPlaceholder('填写图片主题、风格、构图与禁止出现的元素').inputValue()).toBe(before);
    expect(context.pages()).toHaveLength(1);
    const chatgpt = page.getByRole('link', { name: /ChatGPT/ }).filter({ hasNotText: '配置' }).last();
    expect(await chatgpt.getAttribute('href')).toBe('https://chatgpt.com/');
    expect(await chatgpt.getAttribute('rel')).toContain('noopener');
    await assertFits(page); await context.close();
  }, 60000);

  it('runs the explicit OpenAI image adapter once, persists source and usage, and keeps the article a draft', async () => {
    env.AI_IMAGE_API_KEY = 'synthetic-browser-image-key';
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify({ image_adapter: 'openai', image_model: 'synthetic-image-model', image_base_url: 'https://api.openai.com/v1', image_size: '1536x1024', image_quality: 'medium', image_format: 'jpeg' }));
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: png }], usage: { input_tokens: 10, output_tokens: 12 } }));
    const { context, page } = await pageFor(); await openDetail(page);
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 无')).toBeVisible();
    expect(spy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ size: '1536x1024', quality: 'medium', output_format: 'jpeg', n: 1 });
    const row: any = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(contentId);
    expect(row.status).toBe('draft'); expect(row.reviewed_version).toBeNull();
    const image: any = db.sqlite.prepare('SELECT * FROM ai_images WHERE content_id=?').get(contentId);
    expect(image.prompt).toContain('"source":"api"'); expect(env.R2.objects.has(image.r2_key)).toBe(true); expect(row.image).toBe(image.url);
    const task: any = db.sqlite.prepare('SELECT * FROM ai_tasks WHERE content_id=?').get(contentId);
    expect(task.input_snapshot).toContain('idempotency'); expect(task.output_snapshot).toContain('output_tokens');
    expect(task.input_snapshot + task.output_snapshot).not.toContain(env.AI_IMAGE_API_KEY);
    await assertFits(page); await context.close();
  }, 120000);

  it('saves the OpenAI preset as non-secret settings without choosing a paid model or touching text configuration', async () => {
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify({ text_model: 'synthetic-text-model', text_base_url: 'https://text.example.com/v1', image_model: 'synthetic-existing-image-model' }));
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('configuration must not generate an image'));
    const { context, page } = await pageFor(320);
    await page.goto(`${base}/admin/ai-content?tab=settings`);
    await page.getByRole('button', { name: 'OpenAI Images预设', exact: true }).click();
    await browserExpect(page.getByLabel('图片API地址', { exact: true })).toHaveValue('https://api.openai.com/v1');
    await browserExpect(page.getByLabel('图片模型', { exact: true })).toHaveValue('synthetic-existing-image-model');
    await page.getByRole('button', { name: '保存非密钥配置', exact: true }).click();
    await browserExpect(page.getByText('非密钥配置已保存；每篇文章仍需人工审核后排期。', { exact: true })).toBeVisible();
    const stored = JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json));
    expect(stored).toMatchObject({ image_adapter: 'openai', image_base_url: 'https://api.openai.com/v1', image_size: '1536x1024', image_quality: 'medium', image_format: 'jpeg', image_model: 'synthetic-existing-image-model', text_model: 'synthetic-text-model', text_base_url: 'https://text.example.com/v1' });
    expect(stored).not.toHaveProperty('AI_IMAGE_API_KEY'); expect(spy).not.toHaveBeenCalled();
    await assertFits(page); await context.close();
  }, 60000);

  it('shows unknown billing on an interrupted API request without automatic retries', async () => {
    env.AI_IMAGE_API_KEY = 'synthetic-browser-image-key';
    env.AI_IMAGE_MODEL = 'synthetic-model'; env.AI_IMAGE_BASE_URL = 'https://image.example.com/v1';
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('synthetic interruption'));
    const { context, page } = await pageFor(); await openDetail(page);
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await browserExpect(page.getByRole('alert')).toContainText('计费结果未知');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(db.sqlite.prepare('SELECT status FROM ai_contents WHERE id=?').get(contentId)?.status).toBe('failed');
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_images').get()?.n).toBe(0);
    await context.close();
  }, 60000);
});
