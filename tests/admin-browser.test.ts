import { beforeAll, afterAll, it, expect, describe } from 'vitest';
import { chromium, Browser, expect as browserExpect } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { mkdirSync } from 'node:fs';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import * as upload from '../functions/api/admin/upload';
import * as news from '../functions/api/cms/news';
import * as detail from '../functions/api/cms/news/[id]';
import type { AIContentEnv } from '../functions/_shared/ai-content';

// 需本地Vite和Chromium。默认单元测试不隐式启动浏览器；RUN_BROWSER_TESTS=1 显式运行。
// 浏览器拦截HTTP请求后调用实际Functions + SQLite，不使用假API响应或外部AI服务。
const enabled = process.env.RUN_BROWSER_TESTS === '1';
describe.skipIf(!enabled)('Admin browser acceptance with real handlers', () => {
  let browser: Browser, db: SQLiteD1, env: AIContentEnv, token: string;
  beforeAll(async () => {
    db = new SQLiteD1(); db.migrate();
    env = { DB: db.asD1(), R2: fakeR2() as unknown as R2Bucket, ADMIN_JWT_SECRET: 'browser-test-secret-not-production', R2_PUBLIC_URL: 'https://media.example.com', CONTENT_SOURCE_ENCRYPTION_KEY: '33'.repeat(32) };
    token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
    mkdirSync('artifacts/screenshots', { recursive: true });
  });
  afterAll(async () => { await browser?.close(); db?.close(); });
  it('operates the complete import-review-schedule-publish-withdraw flow through the UI', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => void dialog.accept());
    await page.addInitScript(value => { localStorage.setItem('admin_token', value); localStorage.setItem('admin_username', 'admin'); }, token);
    await page.route('**/api/**', async route => {
      const incoming = route.request();
      const request = new Request(incoming.url(), { method: incoming.method(), headers: incoming.headers(), body: ['GET','HEAD'].includes(incoming.method()) ? undefined : incoming.postDataBuffer() || undefined });
      const path = new URL(request.url).pathname;
      let response: Response;
      if (path.startsWith('/api/admin/ai-content')) response = await handleAIContent(request, env);
      else if (path === '/api/admin/upload') response = await upload.onRequestPost({ env, request } as never);
      else if (path === '/api/cms/news') response = await news.onRequestGet({ env, request } as never);
      else if (/^\/api\/cms\/news\/\d+$/.test(path)) response = await detail.onRequestGet({ env, request, params: { id: path.split('/').pop() } } as never);
      else response = Response.json({ error: 'Unsupported test path' }, { status: 404 });
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    });
    await page.goto('http://127.0.0.1:3000/admin/ai-content');
    await browserExpect(page.getByRole('heading', { name: 'AI内容运营中心' })).toBeVisible();
    const files = Array.from({ length: 30 }, (_, index) => {
      const text = [`文章标题：浏览器合成文章${index + 1}`, '文章分类：技术文章', 'SEO标题：浏览器SEO', 'SEO描述：软件验收测试', '文章摘要：浏览器测试摘要', '正文：', `浏览器测试正文第${index + 1}篇。`];
      const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${text.map(t => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
      return { name: `浏览器方案${index + 1}.docx`, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from(zipSync({ 'word/document.xml': strToU8(xml) })) };
    });
    await page.locator('input[type=file][multiple]').setInputFiles(files);
    await browserExpect(page.getByText('完成 30/30；成功 30；重复 0；失败 0')).toBeVisible({ timeout: 60000 });
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM content_sources').get()?.count).toBe(30);
    await page.screenshot({ path: 'artifacts/screenshots/ai-content-import.png', fullPage: false });
    await page.getByRole('link', { name: '查看导入结果' }).first().click();
    await browserExpect(page.getByRole('heading', { name: 'AI素材详情 #1' })).toBeVisible();
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toHaveValue('浏览器合成文章1');
    await page.getByLabel('中文标题', { exact: true }).fill('浏览器人工核对标题');
    await page.getByRole('button', { name: '保存内容（重新审核）' }).click();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 无')).toBeVisible();
    // 没有配置外部AI时，真实API返回503，界面展示错误，不假装生成成功。
    await page.getByRole('button', { name: 'AI整理文章', exact: true }).click();
    await browserExpect(page.getByRole('alert').filter({ hasText: 'HTTP 503' })).toBeVisible();
    await page.getByRole('button', { name: '提交审核', exact: true }).click();
    await page.getByRole('checkbox', { name: /我已人工核对当前版本/ }).check();
    await page.getByRole('button', { name: '审核通过', exact: true }).click();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 2')).toBeVisible();
    await page.getByLabel('发布时间（北京时间）', { exact: true }).fill('2030-01-01T09:00');
    await page.getByRole('button', { name: '确认排期', exact: true }).click();
    await browserExpect(page.getByText('当前排期：', { exact: false })).toBeVisible();
    const schedule = db.sqlite.prepare('SELECT scheduled_at FROM ai_schedules WHERE content_id=1 AND status=\'pending\'').get();
    expect(schedule?.scheduled_at).toBe('2030-01-01T01:00:00.000Z');
    await page.getByRole('button', { name: '取消排期', exact: true }).click();
    await page.getByRole('button', { name: '已审核 · 立即发布', exact: true }).click();
    await browserExpect(page.getByRole('button', { name: '已发布 · 撤回修改', exact: true })).toBeVisible();
    const published = db.sqlite.prepare('SELECT id,published FROM news WHERE ai_content_id=1').get(); expect(published?.published).toBe(1);
    await page.screenshot({ path: 'artifacts/screenshots/ai-content-published.png', fullPage: false });
    await page.getByRole('button', { name: '已发布 · 撤回修改', exact: true }).click();
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toBeEnabled();
    await page.getByLabel('中文标题', { exact: true }).fill('撤回后人工重审标题');
    await page.getByRole('button', { name: '保存内容（重新审核）' }).click();
    await browserExpect(page.getByRole('button', { name: '已审核 · 立即发布', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '提交审核', exact: true }).click();
    await page.getByRole('checkbox', { name: /我已人工核对当前版本/ }).check();
    await page.getByRole('button', { name: '审核通过', exact: true }).click();
    await page.getByRole('button', { name: '已审核 · 立即发布', exact: true }).click();
    await browserExpect(page.getByRole('button', { name: '已发布 · 撤回修改', exact: true })).toBeVisible();
    expect(db.sqlite.prepare('SELECT id,title_zh FROM news WHERE ai_content_id=1').get()).toMatchObject({ id: published?.id, title_zh: '撤回后人工重审标题' });
    await page.getByRole('button', { name: '返回运营中心' }).click();
    await page.getByRole('tab', { name: '企业事实 / AI与排期配置' }).click();
    await page.getByLabel('新增企业事实', { exact: true }).fill('这是一条明确用于测试的已确认企业事实。');
    await page.getByRole('checkbox', { name: /我已人工核实以上陈述/ }).check();
    await page.getByRole('button', { name: '确认并保存事实' }).click();
    await browserExpect(page.getByText('这是一条明确用于测试的已确认企业事实。', { exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: /启用排期发布调度/ }).check();
    await page.getByRole('button', { name: '保存非密钥配置', exact: true }).click();
    await browserExpect(page.getByText('非密钥配置已保存；每篇文章仍需人工审核后排期。')).toBeVisible();
    expect(JSON.parse(String(db.sqlite.prepare('SELECT config_json FROM ai_config').get()?.config_json)).schedule.enabled).toBe(true);
    await page.screenshot({ path: 'artifacts/screenshots/ai-content-config.png', fullPage: false });
    // Simulate the durable state left by an interrupted Pages AI request, not
    // a successful AI response. Recovery must use the actual PUT handler.
    db.sqlite.prepare("UPDATE ai_contents SET status='processing',operation_token='synthetic-interrupted-task' WHERE id=2").run();
    db.sqlite.prepare("INSERT INTO ai_tasks(content_id,type,status,model,version,input_snapshot) VALUES(2,'text','running','synthetic-interrupted-model',1,'{}')").run();
    await page.goto('http://127.0.0.1:3000/admin/ai-content/2');
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toBeDisabled();
    await page.getByRole('button', { name: /取消.*AI任务.*恢复人工编辑/ }).click();
    await browserExpect(page.getByLabel('中文标题', { exact: true })).toBeEnabled();
    await browserExpect(page.getByText('当前版本 v2 · 审核版本 无')).toBeVisible();
    const recovered = db.sqlite.prepare('SELECT status,version,operation_token,reviewed_version FROM ai_contents WHERE id=2').get();
    expect(recovered).toMatchObject({ status: 'draft', version: 2, reviewed_version: null });
    expect(recovered?.operation_token).not.toBe('synthetic-interrupted-task');
    expect(db.sqlite.prepare('SELECT status FROM ai_tasks WHERE content_id=2').get()?.status).toBe('cancelled');
    await page.getByLabel('中文标题', { exact: true }).fill('中断恢复后的人工编辑标题');
    await page.getByRole('button', { name: '保存内容（重新审核）' }).click();
    await browserExpect(page.getByText('当前版本 v3 · 审核版本 无')).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
  }, 180000);
});
