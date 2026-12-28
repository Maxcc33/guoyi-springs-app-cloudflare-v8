import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import { publishSchedule, runPublisher } from '../functions/_shared/ai-content-publisher';
import * as news from '../functions/api/cms/news';
import * as detail from '../functions/api/cms/news/[id]';
import * as sitemap from '../functions/sitemap.xml';
import type { AIContentEnv } from '../functions/_shared/ai-content';

let db: SQLiteD1, env: AIContentEnv, token: string;
export function testDocx(index: number) {
  const lines = [`文章标题：合成测试弹簧文章${index}`, `SEO标题：合成SEO标题${index}`, 'SEO描述：仅用于软件测试，不是公司真实宣传。', '关键词：不锈钢弹簧，压缩弹簧', '文章分类：技术文章', '文章摘要：合成中文摘要', '正文：', `测试文章正文第${index}篇。`, '材料选择需要根据实际应用条件确认。', '配图建议：不锈钢压缩弹簧产品示意', '内链建议：/products'];
  const p = lines.map(line => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join('');
  return zipSync({ 'word/document.xml': strToU8(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p}</w:body></w:document>`) }, { mtime: new Date('2020-01-01T00:00:00Z') });
}
const api = (path = '', method = 'GET', body?: unknown) => handleAIContent(new Request(`https://guoyisprings.com/api/admin/ai-content${path}`, {
  method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
}), env);
async function imported(index = 1) {
  const form = new FormData(); form.append('file', new File([testDocx(index)], `测试运营方案${index}.docx`, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
  return handleAIContent(new Request('https://guoyisprings.com/api/admin/ai-content/import', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }), env);
}
async function scheduled(index = 1) {
  const id = (await (await imported(index)).json()).id;
  // 只通过 API 做人工修改、提交与审核，不通过 SQL伪造审核。
  expect((await api(`/${id}`, 'PUT', { version: 1, title_zh: `已人工核对的测试文章${index}`, title_en: `Manually reviewed synthetic article ${index}`, summary_en: 'Synthetic English summary for software testing.', category_zh: '技术文章', content_zh: '测试第一段\n\n测试第二段', content_en: 'Synthetic first paragraph\n\nSynthetic second paragraph', seo_title: '人工SEO标题', seo_description: '人工SEO描述', keywords: ['测试关键词'] })).status).toBe(200);
  expect((await api(`/${id}/action`, 'POST', { action: 'submit_review', version: 2 })).status).toBe(200);
  expect((await api(`/${id}/action`, 'POST', { action: 'approve', version: 2, acknowledge_warnings: true, note: '软件测试人工审核' })).status).toBe(200);
  const result = await api(`/${id}/action`, 'POST', { action: 'schedule', version: 2, scheduled_at: '2030-01-01T01:00:00.000Z' });
  expect(result.status).toBe(200);
  const scheduleId = (await result.json()).schedule_id;
  return { id, scheduleId };
}
beforeEach(async () => {
  db = new SQLiteD1(); db.migrate();
  env = { DB: db.asD1(), R2: fakeR2() as unknown as R2Bucket, ADMIN_JWT_SECRET: 'integration-test-only-secret-not-for-production', R2_PUBLIC_URL: 'https://media.example.com', CONTENT_SOURCE_ENCRYPTION_KEY: '22'.repeat(32) };
  token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
  await api('/config', 'PUT', { schedule: { weekdays: [1, 3, 5], time: '09:00', timezone: 'Asia/Shanghai', enabled: true } });
});
afterEach(() => { db.close(); vi.restoreAllMocks(); });

describe('First-phase acceptance integration', () => {
  it('imports 30 Chinese DOCX plans, preserves every original, and deduplicates identical files', async () => {
    for (let index = 1; index <= 30; index++) {
      const result = await imported(index); expect(result.status).toBe(200);
      const data = await result.json(); expect(data.success).toBe(true); expect(data.duplicate).not.toBe(true);
    }
    const list = await (await api('?limit=100')).json(); expect(list.total).toBe(30); expect(list.list).toHaveLength(30);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM content_sources').get()?.count).toBe(30);
    expect((env.R2 as unknown as ReturnType<typeof fakeR2>).objects.size).toBe(30);
    const duplicate = await (await imported(1)).json(); expect(duplicate.duplicate).toBe(true);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM ai_contents').get()?.count).toBe(30);
    // 原有已发布新闻不受导入影响。
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM news').get()?.count).toBe(3);
  });
  it('preserves source text and parsed SEO across later manual edits', async () => {
    const id = (await (await imported()).json()).id;
    const original = await (await api(`/${id}`)).json();
    expect(original.content.seo_title).toBe('合成SEO标题1');
    expect(original.content.category_zh).toBe('技术文章');
    expect(original.content.content_zh).toContain('测试文章正文第1篇');
    expect(original.content.content_zh).not.toContain('SEO描述：');
    expect(original.source.raw_text).toContain('SEO描述：');
    await api(`/${id}`, 'PUT', { version: 1, title_zh: '人工修改标题', content_zh: '人工修改正文' });
    const edited = await (await api(`/${id}`)).json();
    expect(edited.source.raw_text).toBe(original.source.raw_text);
    expect(edited.source.parsed_json).toBe(original.source.parsed_json);
    expect(edited.content.version).toBe(2);
  });
  it('publishes one news row shared by com and cn and rejects legacy API bypass', async () => {
    const { id, scheduleId } = await scheduled();
    expect((await publishSchedule(env, scheduleId, '2030-01-01T01:01:00.000Z')).published).toBe(true);
    const row = db.sqlite.prepare('SELECT id FROM news WHERE ai_content_id=?').get(id)!;
    for (const origin of ['https://guoyisprings.com', 'https://guoyisprings.cn']) {
      const response = await detail.onRequestGet({ env, request: new Request(`https://guoyisprings.com/api/cms/news/${row.id}`, { headers: { Origin: origin } }), params: { id: String(row.id) } } as never);
      expect(response.status).toBe(200); expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      const value = await response.json(); expect(value.ai_content_id).toBe(id); expect(value.title_zh).toBe('已人工核对的测试文章1');
      expect(value.title_en).toBe('Manually reviewed synthetic article 1'); expect(value.summary_en).toBe('Synthetic English summary for software testing.');
      expect(JSON.parse(value.content_en)).toEqual(['Synthetic first paragraph', 'Synthetic second paragraph']); expect(value.category_en).toBe('Technical Article');
    }
    const mutation = new Request(`https://guoyisprings.com/api/cms/news/${row.id}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ published: 1, title_zh: '绕过审核' }) });
    expect((await detail.onRequestPut({ env, request: mutation, params: { id: String(row.id) } } as never)).status).toBe(409);
    const deletion = new Request(mutation.url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    expect((await detail.onRequestDelete({ env, request: deletion, params: { id: String(row.id) } } as never)).status).toBe(409);
    const map = await sitemap.onRequestGet({ env } as never); expect(await map.text()).toContain(`/news/${row.id}`);
    const publicList = await news.onRequestGet({ env, request: new Request('https://guoyisprings.com/api/cms/news') } as never); expect((await publicList.json()).total).toBe(4);
  });
  it('requires re-review after withdrawing a published article and reuses its original news ID', async () => {
    const { id, scheduleId } = await scheduled();
    await publishSchedule(env, scheduleId, '2030-01-01T01:01:00.000Z');
    const before = db.sqlite.prepare('SELECT id FROM news WHERE ai_content_id=?').get(id)!;
    const withdraw = await api(`/${id}/action`, 'POST', { action: 'withdraw', version: 2 }); expect(withdraw.status).toBe(200);
    expect(db.sqlite.prepare('SELECT published FROM news WHERE id=?').get(before.id)?.published).toBe(0);
    let content = (await (await api(`/${id}`)).json()).content;
    expect((await api(`/${id}`, 'PUT', { version: content.version, title_zh: '重审后的新标题', title_en: 'Re-reviewed synthetic title' })).status).toBe(200);
    content = (await (await api(`/${id}`)).json()).content;
    expect((await api(`/${id}/action`, 'POST', { action: 'publish_now', version: content.version })).status).toBe(409);
    await api(`/${id}/action`, 'POST', { action: 'submit_review', version: content.version });
    await api(`/${id}/action`, 'POST', { action: 'approve', version: content.version, acknowledge_warnings: true });
    expect((await api(`/${id}/action`, 'POST', { action: 'publish_now', version: content.version })).status).toBe(200);
    const after = db.sqlite.prepare('SELECT id,title_zh,published FROM news WHERE ai_content_id=?').get(id)!;
    expect(after.id).toBe(before.id); expect(after.title_zh).toBe('重审后的新标题'); expect(after.published).toBe(1);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM news WHERE ai_content_id=?').get(id)?.count).toBe(1);
  });
  it('rolls back a failed publishing batch, logs retry, and successfully retries without duplication', async () => {
    const { id, scheduleId } = await scheduled(); db.failNextBatch = true;
    expect((await publishSchedule(env, scheduleId, '2030-01-01T01:01:00.000Z')).published).toBe(false);
    expect(db.sqlite.prepare('SELECT id FROM news WHERE ai_content_id=?').get(id)).toBeUndefined();
    expect(db.sqlite.prepare('SELECT status FROM ai_schedules WHERE id=?').get(scheduleId)?.status).toBe('retry');
    expect((await runPublisher(env, '2030-01-01T01:10:00.000Z')).published).toBe(1);
    expect((await runPublisher(env, '2030-01-01T01:15:00.000Z')).published).toBe(0);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM news WHERE ai_content_id=?').get(id)?.count).toBe(1);
  });
  it('publishes a same-version API retry after five batch failures without reviving the historical failed schedule', async () => {
    const { id, scheduleId } = await scheduled();
    const start = Date.parse('2030-01-01T01:01:00.000Z');
    for (let attempt = 0; attempt < 5; attempt++) {
      db.failNextBatch = true;
      const clock = new Date(start + attempt * 20 * 60000).toISOString();
      expect(await publishSchedule(env, scheduleId, clock)).toEqual({ published: false, claimed: true });
    }
    expect(db.sqlite.prepare('SELECT status,attempts FROM ai_schedules WHERE id=?').get(scheduleId)).toMatchObject({ status: 'failed', attempts: 5 });
    expect(db.sqlite.prepare('SELECT status,version,reviewed_version FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'failed', version: 2, reviewed_version: 2 });
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM news WHERE ai_content_id=?').get(id)?.count).toBe(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM ai_publish_logs WHERE schedule_id=? AND status='retry'").get(scheduleId)?.count).toBe(4);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM ai_publish_logs WHERE schedule_id=? AND status='failed'").get(scheduleId)?.count).toBe(1);

    const retry = await api(`/${id}/action`, 'POST', { action: 'retry', version: 2 });
    expect(retry.status).toBe(200);
    const freshId = (await retry.json()).schedule_id;
    expect(freshId).toBeGreaterThan(scheduleId);
    expect(db.sqlite.prepare('SELECT status,version,attempts FROM ai_schedules WHERE id=?').get(freshId)).toMatchObject({ status: 'pending', version: 2, attempts: 0 });
    expect(db.sqlite.prepare('SELECT status,version,reviewed_version FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'scheduled', version: 2, reviewed_version: 2 });

    expect(await runPublisher(env, '2030-01-01T04:00:00.000Z')).toEqual({ checked: 1, published: 1 });
    expect(db.sqlite.prepare('SELECT status,attempts FROM ai_schedules WHERE id=?').get(scheduleId)).toMatchObject({ status: 'failed', attempts: 5 });
    expect(db.sqlite.prepare('SELECT status,attempts FROM ai_schedules WHERE id=?').get(freshId)).toMatchObject({ status: 'published', attempts: 1 });
    expect(db.sqlite.prepare('SELECT status,version,reviewed_version,news_id FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'published', version: 2, reviewed_version: 2, news_id: expect.any(Number) });
    expect(await runPublisher(env, '2030-01-01T04:05:00.000Z')).toEqual({ checked: 0, published: 0 });
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM news WHERE ai_content_id=?').get(id)?.count).toBe(1);
  });
  it('recovers an expired fifth-attempt lease and ignores the old executor failure after an API retry', async () => {
    const { id, scheduleId } = await scheduled();
    const start = Date.parse('2030-01-01T01:01:00.000Z');
    for (let attempt = 0; attempt < 4; attempt++) {
      db.failNextBatch = true;
      expect((await publishSchedule(env, scheduleId, new Date(start + attempt * 20 * 60000).toISOString())).claimed).toBe(true);
    }
    let entered!: () => void, release!: () => void;
    const paused = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    // 暂停第五次发布事务，模拟执行器超过 lease；其迟到失败不能回写新排期。
    const batch = vi.spyOn(db, 'batch').mockImplementationOnce(async () => {
      entered();
      await resume;
      throw new Error('迟到的旧发布执行器失败');
    });
    const oldExecutor = publishSchedule(env, scheduleId, '2030-01-01T03:00:00.000Z');
    await paused;
    try {
      expect(db.sqlite.prepare('SELECT status,attempts,lease_token FROM ai_schedules WHERE id=?').get(scheduleId)).toMatchObject({ status: 'running', attempts: 5, lease_token: expect.any(String) });
      expect(await runPublisher(env, '2030-01-01T03:03:00.000Z')).toEqual({ checked: 0, published: 0 });
      expect(db.sqlite.prepare('SELECT status,attempts,lease_token,lease_until FROM ai_schedules WHERE id=?').get(scheduleId)).toMatchObject({ status: 'failed', attempts: 5, lease_token: null, lease_until: null });
      expect(db.sqlite.prepare('SELECT status,version FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'failed', version: 2 });
      const retry = await api(`/${id}/action`, 'POST', { action: 'retry', version: 2 });
      expect(retry.status).toBe(200);
      const freshId = (await retry.json()).schedule_id;
      expect(freshId).toBeGreaterThan(scheduleId);
      release();
      expect(await oldExecutor).toEqual({ published: false, claimed: true });
      expect(db.sqlite.prepare('SELECT status,version,reviewed_version FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'scheduled', version: 2, reviewed_version: 2 });
      expect(db.sqlite.prepare('SELECT status,attempts FROM ai_schedules WHERE id=?').get(freshId)).toMatchObject({ status: 'pending', attempts: 0 });
      expect(db.sqlite.prepare('SELECT last_error FROM ai_schedules WHERE id=?').get(scheduleId)?.last_error).toBe('发布 lease 到期且已达重试上限');
      expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM ai_publish_logs WHERE schedule_id=? AND status='failed'").get(scheduleId)?.count).toBe(1);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM news WHERE ai_content_id=?').get(id)?.count).toBe(0);
      expect(await runPublisher(env, '2030-01-01T03:04:00.000Z')).toEqual({ checked: 1, published: 1 });
      expect(db.sqlite.prepare('SELECT status FROM ai_schedules WHERE id=?').get(scheduleId)?.status).toBe('failed');
      expect(db.sqlite.prepare('SELECT status FROM ai_schedules WHERE id=?').get(freshId)?.status).toBe('published');
      expect(db.sqlite.prepare('SELECT status,version,news_id FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'published', version: 2, news_id: expect.any(Number) });
      expect(await runPublisher(env, '2030-01-01T03:05:00.000Z')).toEqual({ checked: 0, published: 0 });
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM news WHERE ai_content_id=?').get(id)?.count).toBe(1);
    } finally {
      release();
      await oldExecutor;
      batch.mockRestore();
    }
  });
});
