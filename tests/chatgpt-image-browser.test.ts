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
    await browserExpect(page.getByRole('status').filter({ hasText: '非密钥配置已保存，但尚缺' })).toContainText('AI_TEXT_API_KEY');
    await browserExpect(page.getByRole('status').filter({ hasText: '非密钥配置已保存，但尚缺' })).toContainText('AI_IMAGE_API_KEY');
    const stored = JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json));
    expect(stored).toMatchObject({ image_adapter: 'openai', image_base_url: 'https://api.openai.com/v1', image_size: '1536x1024', image_quality: 'medium', image_format: 'jpeg', image_model: 'synthetic-existing-image-model', text_model: 'synthetic-text-model', text_base_url: 'https://text.example.com/v1' });
    expect(stored).not.toHaveProperty('AI_IMAGE_API_KEY'); expect(spy).not.toHaveBeenCalled();
    await assertFits(page); await context.close();
  }, 60000);

  it('only prefills the Seedream preset, preserves text/facts/schedule, and persists non-secret transparent PNG settings after refresh on mobile', async () => {
    const initial = {
      text_model: 'synthetic-text-model', text_base_url: 'https://text.example.com/v1',
      image_model: 'synthetic-existing-image-model', image_base_url: 'https://image.example.com/v1',
      image_adapter: 'compatible', image_size: 'auto', image_quality: 'high', image_format: 'webp',
      schedule: { weekdays: [2, 4], time: '11:35', timezone: 'Asia/Shanghai', enabled: false },
    };
    env.AI_IMAGE_API_KEY = 'synthetic-volcengine-browser-key';
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify(initial));
    db.sqlite.prepare('INSERT INTO ai_facts(statement,confirmed,confirmed_by) VALUES(?,1,?)').run('Synthetic confirmed fact only', 'browser-fixture');
    const factsBefore = db.sqlite.prepare('SELECT * FROM ai_facts').all();
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('settings must never generate or call an AI provider'));
    const { context, page } = await pageFor(320);
    const errors: string[] = [], saves: Record<string, unknown>[] = [], actions: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/admin/ai-content/config' && request.method() === 'PUT') saves.push(request.postDataJSON());
      if (path.endsWith('/action')) actions.push(path);
    });
    await page.goto(`${base}/admin/ai-content?tab=settings`);
    await browserExpect(page.getByRole('button', { name: '火山引擎Seedream预设', exact: true })).toBeVisible();

    // Adapter selection normalizes legacy auto/WebP but never guesses a model/address.
    await page.getByLabel('图片API适配模式', { exact: true }).selectOption('volcengine');
    await browserExpect(page.getByLabel('图片尺寸', { exact: true })).toHaveValue('2K');
    await browserExpect(page.getByLabel('图片输出格式', { exact: true })).toHaveValue('jpeg');
    await browserExpect(page.getByLabel('图片模型', { exact: true })).toHaveValue(initial.image_model);
    await browserExpect(page.getByLabel('图片API地址', { exact: true })).toHaveValue(initial.image_base_url);
    await page.getByRole('button', { name: '火山引擎Seedream预设', exact: true }).click();
    await browserExpect(page.getByRole('status').filter({ hasText: '已预填火山引擎图片配置' })).toContainText('尚未保存或调用API');
    await browserExpect(page.getByRole('status').filter({ hasText: '已预填火山引擎图片配置' })).toContainText('用户指定');
    await browserExpect(page.getByLabel('图片API地址', { exact: true })).toHaveValue('https://ark.cn-beijing.volces.com/api/v3');
    await browserExpect(page.getByLabel('图片模型', { exact: true })).toHaveValue('doubao-seedream-5-5-261028');
    await browserExpect(page.getByLabel('图片背景', { exact: true })).toHaveValue('opaque');
    await browserExpect(page.getByLabel('图片水印', { exact: true })).toBeChecked();
    await browserExpect(page.getByLabel('图片质量', { exact: true })).toBeDisabled();
    await browserExpect(page.getByLabel('文本模型', { exact: true })).toHaveValue(initial.text_model);
    await browserExpect(page.getByLabel('文本API地址', { exact: true })).toHaveValue(initial.text_base_url);
    await browserExpect(page.getByLabel('发布时间', { exact: true })).toHaveValue(initial.schedule.time);
    await browserExpect(page.getByLabel('周二', { exact: true })).toBeChecked();
    await browserExpect(page.getByLabel('周四', { exact: true })).toBeChecked();
    await browserExpect(page.getByLabel('启用排期发布调度', { exact: false })).not.toBeChecked();
    expect(JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json))).toEqual(initial);
    expect(db.sqlite.prepare('SELECT * FROM ai_facts').all()).toEqual(factsBefore);
    expect(saves).toEqual([]); expect(actions).toEqual([]); expect(spy).not.toHaveBeenCalled();

    // OpenAI prefill must retain the Seedream name and reset all legal OpenAI output options.
    await page.getByRole('button', { name: 'OpenAI Images预设', exact: true }).click();
    await browserExpect(page.getByLabel('图片模型', { exact: true })).toHaveValue('doubao-seedream-5-5-261028');
    await browserExpect(page.getByLabel('图片尺寸', { exact: true })).toHaveValue('1536x1024');
    await browserExpect(page.getByLabel('图片质量', { exact: true })).toHaveValue('medium');
    await browserExpect(page.getByRole('status').filter({ hasText: '已填入OpenAI Images地址' })).toContainText('请自行填写');
    await browserExpect(page.getByLabel('图片背景', { exact: true })).toHaveCount(0);
    await browserExpect(page.getByLabel('图片水印', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '火山引擎Seedream预设', exact: true }).click();
    await page.getByLabel('图片背景', { exact: true }).selectOption('transparent');
    await browserExpect(page.getByLabel('图片输出格式', { exact: true })).toHaveValue('png');
    await page.getByLabel('图片输出格式', { exact: true }).selectOption('jpeg');
    await browserExpect(page.getByLabel('图片背景', { exact: true })).toHaveValue('opaque');
    await page.getByLabel('图片背景', { exact: true }).selectOption('transparent');
    await page.getByLabel('图片水印', { exact: true }).uncheck();
    await assertFits(page);
    for (const label of ['图片API适配模式', '图片尺寸', '图片输出格式', '图片背景']) {
      expect(await page.getByLabel(label, { exact: true }).evaluate(element => getComputedStyle(element).fontSize)).toBe('16px');
    }
    await page.getByRole('button', { name: '保存非密钥配置', exact: true }).click();
    await browserExpect(page.getByRole('status').filter({ hasText: '非密钥配置已保存，但尚缺' })).toContainText('AI_TEXT_API_KEY');
    await browserExpect(page.getByRole('status').filter({ hasText: '非密钥配置已保存，但尚缺' })).not.toContainText('AI_IMAGE_API_KEY');
    expect(saves).toHaveLength(1);
    expect(saves[0]).toEqual({
      text_model: initial.text_model, text_base_url: initial.text_base_url,
      image_model: 'doubao-seedream-5-5-261028', image_base_url: 'https://ark.cn-beijing.volces.com/api/v3',
      image_adapter: 'volcengine', image_size: '2K', image_quality: 'medium', image_format: 'png',
      image_background: 'transparent', image_watermark: false, schedule: initial.schedule,
    });
    for (const field of ['AI_IMAGE_API_KEY', 'api_key', 'image_configured', 'text_configured', 'r2_configured', 'image_config_missing']) expect(saves[0]).not.toHaveProperty(field);
    expect(JSON.stringify(saves)).not.toContain(env.AI_IMAGE_API_KEY);
    const stored = JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json));
    expect(stored).toMatchObject(saves[0]); expect(stored).not.toHaveProperty('AI_IMAGE_API_KEY');
    expect(db.sqlite.prepare('SELECT * FROM ai_facts').all()).toEqual(factsBefore);
    await page.reload();
    await browserExpect(page.getByLabel('图片API适配模式', { exact: true })).toHaveValue('volcengine');
    await browserExpect(page.getByLabel('图片模型', { exact: true })).toHaveValue('doubao-seedream-5-5-261028');
    await browserExpect(page.getByLabel('图片尺寸', { exact: true })).toHaveValue('2K');
    await browserExpect(page.getByLabel('图片输出格式', { exact: true })).toHaveValue('png');
    await browserExpect(page.getByLabel('图片背景', { exact: true })).toHaveValue('transparent');
    await browserExpect(page.getByLabel('图片水印', { exact: true })).not.toBeChecked();
    await browserExpect(page.getByLabel('文本模型', { exact: true })).toHaveValue(initial.text_model);
    await browserExpect(page.getByLabel('发布时间', { exact: true })).toHaveValue(initial.schedule.time);
    await browserExpect(page.getByLabel('启用排期发布调度', { exact: false })).not.toBeChecked();
    expect(await page.locator('body').textContent()).not.toContain(env.AI_IMAGE_API_KEY);
    expect(actions).toEqual([]); expect(spy).not.toHaveBeenCalled(); expect(errors).toEqual([]);
    await assertFits(page); await context.close();
  }, 120000);

  it('runs Seedream once from the article UI, downloads its temporary URL to R2 and requires a new human review', async () => {
    env.AI_IMAGE_API_KEY = 'synthetic-volcengine-browser-key';
    const model = 'doubao-seedream-5-5-261028';
    const root = 'https://ark.cn-beijing.volces.com/api/v3';
    const signedURL = 'https://synthetic.tos-cn-beijing.volces.com/browser.png?signature=synthetic-browser-signature';
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify({ image_adapter: 'volcengine', image_model: model, image_base_url: root, image_size: '2K', image_format: 'jpeg', image_background: 'opaque', image_watermark: true }));
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === `${root}/images/generations`) return Response.json({ data: [{ url: signedURL }], usage: { generated_images: 1 } });
      expect(String(input)).toBe(signedURL); expect(new Headers(init?.headers).has('Authorization')).toBe(false);
      return new Response(new Uint8Array(Buffer.from(png, 'base64')), { headers: { 'Content-Type': 'image/png' } });
    });
    const { context, page } = await pageFor(); await openDetail(page);
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 无')).toBeVisible();
    await browserExpect(page.getByRole('button', { name: '重新生成图片', exact: true })).toBeVisible();
    expect(spy).toHaveBeenCalledTimes(2);
    const payload = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ model, size: '2K', response_format: 'url', output_format: 'jpeg', background: 'opaque', stream: false, watermark: true });
    for (const field of ['n', 'quality', 'output_compression', 'image', 'layer_decomposition']) expect(payload).not.toHaveProperty(field);
    const row: any = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(contentId);
    const image: any = db.sqlite.prepare('SELECT * FROM ai_images WHERE content_id=?').get(contentId);
    expect(row.status).toBe('draft'); expect(row.reviewed_version).toBeNull(); expect(row.scheduled_at).toBeNull();
    expect(image.url).toMatch(/^https:\/\/media\.example\.com\/cms\/ai-content\//);
    expect(row.image).toBe(image.url); expect(env.R2.objects.has(image.r2_key)).toBe(true);
    expect(JSON.parse(image.prompt)).toMatchObject({ source: 'api', model });
    const task: any = db.sqlite.prepare('SELECT * FROM ai_tasks WHERE content_id=?').get(contentId);
    expect(task.status).toBe('completed'); expect(task.output_snapshot).toContain('volcengine');
    expect(task.input_snapshot + task.output_snapshot).not.toContain(env.AI_IMAGE_API_KEY);
    expect(task.input_snapshot + task.output_snapshot).not.toContain('synthetic-browser-signature');
    await browserExpect(page.getByRole('button', { name: '审核通过', exact: true })).toBeDisabled();
    await assertFits(page); await context.close();
  }, 120000);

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
