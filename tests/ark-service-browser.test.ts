import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { chromium, webkit, type Browser, type Page, expect as browserExpect } from '@playwright/test';
import { SQLiteD1 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import { VOLCENGINE_TEXT_BASE_URL, VOLCENGINE_TEXT_MODEL } from '../frontend/src/lib/aiServiceProviders';

// Parent agent runs this explicitly against local Vite. No production or live AI.
const enabled = process.env.RUN_ARK_SERVICE_BROWSER_TESTS === '1';
const engine = process.env.BROWSER_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const base = 'http://127.0.0.1:3000';
const chinese = { title_zh: '合成弹簧技术文章', summary_zh: '合成测试摘要。', content_zh: '合成弹簧技术说明，不用于生产。' };
const english = { title_en: 'Synthetic spring article', summary_en: 'Synthetic test summary.', content_en: 'Synthetic spring technical content, not for production.' };
const organized = { ...chinese, ...english, category_zh: '技术文章', category_en: 'Technical Article' };
const response = (value: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });

describe.skipIf(!enabled)(`Ark service frontend browser contracts (${engine}, hermetic mocks)`, () => {
  let browser: Browser, db: SQLiteD1, env: any, token: string, contentID: number;
  let providerFetch: ReturnType<typeof vi.spyOn>;
  beforeAll(async () => {
    browser = engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  });
  beforeEach(async () => {
    // Fail closed before any handler or UI runs. Tests opt into one-shot responses.
    providerFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected fetch: all external services are blocked'));
    db = new SQLiteD1(); db.migrate();
    env = { DB: db.asD1(), ADMIN_JWT_SECRET: 'synthetic-ark-browser-jwt' };
    token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
    db.sqlite.prepare(`INSERT INTO ai_contents(title_zh,title_en,summary_zh,summary_en,content_zh,content_en,category_zh,category_en,image_prompt,status)
      VALUES(?,?,?,?,?,?,?,?,?,'draft')`).run(chinese.title_zh, english.title_en, chinese.summary_zh, english.summary_en, chinese.content_zh, english.content_en, '技术文章', 'Technical Article', '合成弹簧概念图，非公司实拍');
    contentID = Number((db.sqlite.prepare('SELECT id FROM ai_contents').get() as any).id);
  });
  afterEach(async () => {
    for (const context of browser?.contexts() || []) await context.close();
    vi.restoreAllMocks(); db?.close();
  });
  afterAll(async () => { await browser?.close(); });

  function configureText() {
    env.AI_TEXT_API_KEY = 'synthetic-ark-browser-key';
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify({ text_model: VOLCENGINE_TEXT_MODEL, text_base_url: VOLCENGINE_TEXT_BASE_URL }));
  }
  async function pageFor(width = 390) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 1024, hasTouch: width < 1024, reducedMotion: 'reduce' });
    await context.addInitScript(value => { localStorage.setItem('admin_token', value); localStorage.setItem('admin_username', 'admin'); }, token);
    const page = await context.newPage();
    const errors: string[] = [], unexpectedAPI: string[] = [], saves: Record<string, unknown>[] = [], actions: string[] = [];
    let configReads = 0, failNextConfigRead = false;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const incoming = route.request(), path = new URL(incoming.url()).pathname;
      if (!path.startsWith('/api/admin/ai-content')) {
        unexpectedAPI.push(`${incoming.method()} ${path}`);
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Unexpected local API path' }) });
      }
      if (path.endsWith('/config') && incoming.method() === 'GET') {
        configReads++;
        if (failNextConfigRead) {
          failNextConfigRead = false;
          return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic config read failure' }) });
        }
      }
      if (path.endsWith('/config') && incoming.method() === 'PUT') saves.push(incoming.postDataJSON());
      if (path.endsWith('/action')) actions.push(incoming.postDataJSON().action);
      const request = new Request(incoming.url(), { method: incoming.method(), headers: incoming.headers(), body: ['GET', 'HEAD'].includes(incoming.method()) ? undefined : incoming.postDataBuffer() || undefined });
      const result = await handleAIContent(request, env);
      return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: Buffer.from(await result.arrayBuffer()) });
    });
    // Registered last (Playwright evaluates routes in reverse order).
    // Only local UI assets and intercepted APIs may proceed; all other origins abort.
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base && !url.pathname.startsWith('/api/')) return route.continue();
      if (url.pathname.startsWith('/api/')) return route.fallback();
      return route.abort();
    });
    return { page, errors, unexpectedAPI, saves, actions, reads: () => configReads, failRead: () => { failNextConfigRead = true; } };
  }
  async function openDetail(page: Page) {
    await page.goto(`${base}/admin/ai-content/${contentID}`);
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toBeEnabled();
    await browserExpect(page.getByRole('button', { name: '刷新AI配置', exact: true })).toBeEnabled();
  }
  async function assertFits(page: Page) {
    const sizes = await page.evaluate(() => ({ width: innerWidth, doc: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
    expect(sizes.doc).toBeLessThanOrEqual(sizes.width + 1); expect(sizes.body).toBeLessThanOrEqual(sizes.width + 1);
  }

  it('prefills text and combined presets without API calls, then rereads saved gaps on mobile', async () => {
    const original = { image_model: 'synthetic-existing-image', image_base_url: 'https://image.example.com/v1', schedule: { weekdays: [2, 4], time: '11:35', timezone: 'Asia/Shanghai', enabled: false } };
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify(original));
    const test = await pageFor(320), { page } = test;
    await page.goto(`${base}/admin/ai-content?tab=settings`);
    await browserExpect(page.getByLabel('文本模型', { exact: true })).toBeVisible();
    expect(await page.getByLabel('文本模型', { exact: true }).inputValue()).toBe('');
    await page.getByText('仅配置一个服务（保留另一项配置）', { exact: true }).click();
    await page.getByRole('button', { name: '火山引擎文本预设', exact: true }).click();
    await browserExpect(page.getByLabel('文本模型', { exact: true })).toHaveValue(VOLCENGINE_TEXT_MODEL);
    await browserExpect(page.getByLabel('文本API地址', { exact: true })).toHaveValue(VOLCENGINE_TEXT_BASE_URL);
    expect(await page.getByLabel('图片模型', { exact: true }).count()).toBe(0);
    expect(JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json))).toEqual(original);
    await browserExpect(page.getByRole('status').filter({ hasText: '已预填火山引擎文本配置' })).toContainText('尚未保存/未调用API');
    await page.getByRole('button', { name: '一键填入火山文本与图片预设', exact: true }).click();
    await browserExpect(page.getByLabel('图片模型', { exact: true })).toHaveValue('doubao-seedream-5-5-261028');
    await browserExpect(page.getByLabel('图片背景', { exact: true })).toHaveValue('opaque');
    await browserExpect(page.getByLabel('图片输出格式', { exact: true })).toHaveValue('jpeg');
    expect(JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json))).toEqual(original);
    expect(test.saves).toEqual([]); expect(test.actions).toEqual([]); expect(providerFetch).not.toHaveBeenCalled();
    const reads = test.reads();
    await page.getByRole('button', { name: '保存非密钥配置', exact: true }).click();
    await browserExpect(page.getByRole('status').filter({ hasText: '非密钥配置已保存，但尚缺' })).toContainText('AI_TEXT_API_KEY');
    await browserExpect(page.getByRole('status').filter({ hasText: '非密钥配置已保存，但尚缺' })).toContainText('AI_IMAGE_API_KEY');
    expect(test.reads()).toBeGreaterThan(reads); expect(test.saves).toHaveLength(1);
    expect(test.saves[0]).toMatchObject({ text_model: VOLCENGINE_TEXT_MODEL, text_base_url: VOLCENGINE_TEXT_BASE_URL, schedule: original.schedule });
    for (const key of ['AI_TEXT_API_KEY', 'AI_IMAGE_API_KEY', 'text_config_missing', 'image_config_missing', 'text_configured', 'image_configured']) expect(test.saves[0]).not.toHaveProperty(key);
    expect(test.actions).toEqual([]); expect(providerFetch).not.toHaveBeenCalled();
    expect(test.errors).toEqual([]); expect(test.unexpectedAPI).toEqual([]); await assertFits(page);
  }, 90000);

  it('diagnoses screenshot-equivalent model/address gaps, saves the explicit preset, and translates after refresh without losing the prompt', async () => {
    env.AI_TEXT_API_KEY = 'synthetic-ark-browser-key';
    const test = await pageFor(), { page } = test;
    page.on('dialog', dialog => void dialog.accept());
    await openDetail(page);
    const textNote = page.getByRole('note', { name: '文字AI配置与按钮说明' });
    await browserExpect(textNote).toContainText('文字服务尚缺：文本模型、文本API地址');
    await browserExpect(textNote).not.toContainText('AI_TEXT_API_KEY');
    await page.getByRole('button', { name: '一键翻译英文', exact: true }).click();
    await browserExpect(page.getByRole('alert')).toContainText('HTTP 503');
    await browserExpect(page.getByRole('alert')).toContainText('文本模型、文本API地址');
    await browserExpect(page.getByRole('alert')).not.toContainText('AI_TEXT_API_KEY');
    expect(providerFetch).not.toHaveBeenCalled();
    expect(db.sqlite.prepare('SELECT version FROM ai_contents WHERE id=?').get(contentID)?.version).toBe(1);
    await page.getByRole('button', { name: '生成配图提示词', exact: true }).click();
    const prompt = await page.getByLabel('图片生成Prompt', { exact: true }).inputValue();
    await browserExpect(page.getByRole('button', { name: '一键翻译英文', exact: true })).toBeDisabled();
    const configLink = page.getByRole('link', { name: '打开文字配置（新窗口）', exact: true });
    await browserExpect(configLink).toHaveAttribute('target', '_blank');
    await browserExpect(configLink).toHaveAttribute('href', '/admin/ai-content?tab=settings');
    // Separate local settings window shares only the synthetic DB; detail stays dirty.
    const settings = await pageFor(320);
    await settings.page.goto(`${base}/admin/ai-content?tab=settings`);
    await settings.page.getByText('仅配置一个服务（保留另一项配置）', { exact: true }).click();
    await settings.page.getByRole('button', { name: '火山引擎文本预设', exact: true }).click();
    expect(settings.saves).toEqual([]); expect(providerFetch).not.toHaveBeenCalled();
    expect(JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json)).text_model).not.toBe(VOLCENGINE_TEXT_MODEL);
    await settings.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const saveConfig = settings.page.getByRole('button', { name: '保存非密钥配置', exact: true });
    await browserExpect(saveConfig).toBeInViewport();
    expect(await saveConfig.evaluate(element => (element as HTMLButtonElement).form?.id)).toBe('ai-service-config');
    const reads = settings.reads(); await saveConfig.click();
    await browserExpect(settings.page.getByRole('status').filter({ hasText: '非密钥配置已保存' })).toBeVisible();
    expect(settings.saves).toHaveLength(1); expect(settings.reads()).toBeGreaterThan(reads);
    expect(settings.saves[0]).toMatchObject({ text_model: VOLCENGINE_TEXT_MODEL, text_base_url: VOLCENGINE_TEXT_BASE_URL });
    expect(JSON.stringify(settings.saves)).not.toContain(env.AI_TEXT_API_KEY);
    expect(settings.actions).toEqual([]); expect(providerFetch).not.toHaveBeenCalled();
    await page.getByRole('button', { name: '刷新文字服务配置', exact: true }).click();
    await browserExpect(textNote).toContainText('文字服务配置项已齐全');
    await browserExpect(page.getByLabel('图片生成Prompt', { exact: true })).toHaveValue(prompt);
    await browserExpect(page.getByRole('button', { name: '一键翻译英文', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '保存内容（重新审核）', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 无', { exact: true })).toBeVisible();
    await browserExpect(page.getByRole('button', { name: '一键翻译英文', exact: true })).toBeEnabled();
    providerFetch.mockImplementationOnce(async (input, init) => {
      expect(String(input)).toBe(`${VOLCENGINE_TEXT_BASE_URL}/chat/completions`);
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: VOLCENGINE_TEXT_MODEL, thinking: { type: 'disabled' } });
      return response({ ...english, title_en: 'Translated after explicit configuration' });
    });
    await page.getByRole('button', { name: '一键翻译英文', exact: true }).click();
    await browserExpect(page.getByLabel('英文标题', { exact: true })).toHaveValue('Translated after explicit configuration');
    await browserExpect(page.getByText('当前版本 v3 · 审核版本 无', { exact: true })).toBeVisible();
    await browserExpect(page.getByLabel('图片生成Prompt', { exact: true })).toHaveValue(prompt);
    expect(providerFetch).toHaveBeenCalledTimes(1); expect(test.actions).toEqual(['translate', 'translate']);
    expect(db.sqlite.prepare('SELECT status,reviewed_version,scheduled_at FROM ai_contents WHERE id=?').get(contentID)).toMatchObject({ status: 'draft', reviewed_version: null, scheduled_at: null });
    expect(test.errors).toEqual([]); expect(test.unexpectedAPI).toEqual([]);
    expect(settings.errors).toEqual([]); expect(settings.unexpectedAPI).toEqual([]);
    await assertFits(page); await assertFits(settings.page);
  }, 120000);

  it('refreshes config independently, preserves an unsaved prompt, and full refresh also rereads config', async () => {
    const test = await pageFor(), { page } = test;
    page.on('dialog', dialog => void dialog.accept());
    await openDetail(page);
    await browserExpect(page.getByText(/^文本AI未配置：/)).toContainText('文本API地址');
    const prompt = '尚未保存的Prompt必须保留';
    await page.getByLabel('图片生成Prompt', { exact: true }).fill(prompt);
    configureText(); const before = test.reads();
    await page.getByRole('button', { name: '刷新AI配置', exact: true }).click();
    await browserExpect(page.getByText(/^文本AI：配置项已齐全/)).toBeVisible();
    expect(test.reads()).toBeGreaterThan(before);
    await browserExpect(page.getByLabel('图片生成Prompt', { exact: true })).toHaveValue(prompt);
    await browserExpect(page.getByText(/^文本AI：配置项已齐全/)).toContainText('R2');
    test.failRead(); await page.getByRole('button', { name: '刷新AI配置', exact: true }).click();
    await browserExpect(page.getByText(/^服务配置读取失败：/)).toBeVisible();
    await browserExpect(page.getByLabel('图片生成Prompt', { exact: true })).toHaveValue(prompt);
    await browserExpect(page.getByRole('note', { name: '文字AI配置与按钮说明' })).toContainText('配置读取失败');
    await browserExpect(page.getByRole('note', { name: '文字AI配置与按钮说明' })).not.toContainText('配置项已齐全');
    const fullBefore = test.reads();
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await browserExpect(page.getByText(/^文本AI：配置项已齐全/)).toBeVisible();
    expect(test.reads()).toBeGreaterThan(fullBefore);
    await browserExpect(page.getByLabel('图片生成Prompt', { exact: true })).toHaveValue('合成弹簧概念图，非公司实拍');
    expect(test.actions).toEqual([]); expect(test.saves).toEqual([]); expect(providerFetch).not.toHaveBeenCalled();
    expect(test.errors).toEqual([]); expect(test.unexpectedAPI).toEqual([]);
  }, 90000);

  it('organizes and translates exactly once each after billing confirmation without R2', async () => {
    configureText();
    const test = await pageFor(), { page } = test;
    const dialogs: string[] = [];
    page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.accept(); });
    // Every permitted provider response is consumed once; extra/retry calls fail closed.
    providerFetch.mockImplementationOnce(async (input, init) => {
      expect(String(input)).toBe(`${VOLCENGINE_TEXT_BASE_URL}/chat/completions`);
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: VOLCENGINE_TEXT_MODEL, thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
      return response(organized);
    }).mockImplementationOnce(async (input, init) => {
      expect(String(input)).toBe(`${VOLCENGINE_TEXT_BASE_URL}/chat/completions`);
      expect(JSON.parse(String(init?.body))).toMatchObject({ thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
      return response({ ...english, title_en: 'Translated synthetic spring article' });
    });
    await openDetail(page);
    await page.getByRole('button', { name: 'AI整理文章', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 无', { exact: true })).toBeVisible();
    expect(dialogs[0]).toContain('文本API'); expect(dialogs[0]).toContain('可能收费');
    expect(providerFetch).toHaveBeenCalledTimes(1);
    await page.getByRole('button', { name: '一键翻译英文', exact: true }).click();
    await browserExpect(page.getByLabel('英文标题', { exact: true })).toHaveValue('Translated synthetic spring article');
    await browserExpect(page.getByText('当前版本 v3 · 审核版本 无', { exact: true })).toBeVisible();
    expect(dialogs[1]).toContain('文本API'); expect(dialogs[1]).toContain('可能收费');
    expect(providerFetch).toHaveBeenCalledTimes(2); expect(test.actions).toEqual(['process', 'translate']);
    const row: any = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(contentID);
    expect(row.status).toBe('draft'); expect(row.reviewed_version).toBeNull(); expect(row.scheduled_at).toBeNull();
    expect(env.R2).toBeUndefined();
    const beforeDialogs = dialogs.length;
    await page.getByRole('button', { name: '提交审核', exact: true }).click();
    await browserExpect(page.getByRole('checkbox', { name: /我已人工核对当前版本/ })).toBeEnabled();
    expect(dialogs).toHaveLength(beforeDialogs); expect(providerFetch).toHaveBeenCalledTimes(2);
    expect(test.errors).toEqual([]); expect(test.unexpectedAPI).toEqual([]); await assertFits(page);
  }, 120000);

  it('allows cancelling the paid automatic translation when submitting an incomplete English article', async () => {
    db.sqlite.prepare("UPDATE ai_contents SET title_en='',summary_en='',content_en='' WHERE id=?").run(contentID);
    const test = await pageFor(), { page } = test;
    const dialogs: string[] = [];
    page.on('dialog', dialog => { dialogs.push(dialog.message()); void dialog.dismiss(); });
    await openDetail(page);
    await page.getByRole('button', { name: '提交审核', exact: true }).click();
    expect(dialogs).toHaveLength(1); expect(dialogs[0]).toContain('自动调用文本API翻译（可能收费）');
    expect(test.actions).toEqual([]); expect(providerFetch).not.toHaveBeenCalled();
    await browserExpect(page.getByLabel('英文标题', { exact: true })).toBeEnabled();
    expect(db.sqlite.prepare('SELECT status,version FROM ai_contents WHERE id=?').get(contentID)).toMatchObject({ status: 'draft', version: 1 });
    expect(test.errors).toEqual([]); expect(test.unexpectedAPI).toEqual([]);
  }, 60000);
});
