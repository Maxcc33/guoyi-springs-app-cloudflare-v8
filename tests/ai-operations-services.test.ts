import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import { assertActiveAIService } from '../functions/_shared/ai-content-services';
import { DEFAULT_SCHEDULE, readConfig, type ServiceConfig } from '../functions/_shared/ai-content-ai';

let db: SQLiteD1, env: any, token: string;
let providerFetch: ReturnType<typeof vi.spyOn>;
const retired: ServiceConfig = { text_model: 'synthetic-old-text', text_base_url: 'https://api.openai.com/v1', image_model: 'synthetic-old-image', image_base_url: 'https://api.openai.com/v1', image_adapter: 'openai', schedule: DEFAULT_SCHEDULE };

beforeEach(async () => {
  providerFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network: operation tests are closed'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = new SQLiteD1(); db.migrate();
  env = { DB: db.asD1(), R2: fakeR2(), R2_PUBLIC_URL: 'https://media.example.com', ADMIN_JWT_SECRET: 'synthetic-operation-jwt', AI_TEXT_API_KEY: 'synthetic-operation-text', AI_IMAGE_API_KEY: 'synthetic-operation-image' };
  token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
  db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify(retired));
});
afterEach(() => { db.close(); vi.restoreAllMocks(); });

function fixture(incomplete = false) {
  return Number(db.sqlite.prepare(`INSERT INTO ai_contents(title_zh,summary_zh,content_zh,title_en,summary_en,content_en,category_zh,category_en,image_prompt,status)
    VALUES(?,?,?,?,?,?,?,? ,?,'draft')`).run('合成弹簧文章', '合成摘要', '合成弹簧原文', incomplete ? '' : 'Synthetic spring article', incomplete ? '' : 'Synthetic summary', incomplete ? '' : 'Synthetic spring original', '技术文章', 'Technical Article', '合成弹簧概念图').lastInsertRowid);
}
function api(id: number, action: string, extra: Record<string, unknown> = {}) {
  return handleAIContent(new Request(`https://guoyisprings.com/api/admin/ai-content/${id}/action`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, version: 1, ...extra }) }), env);
}

describe('Retired service live operations and preserved manual workflow', () => {
  it.each(['process', 'translate', 'submit_review'])('blocks retired %s text calls before network, preserving original fields and version', async action => {
    const id = fixture(action === 'submit_review');
    const original = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id)!;
    const response = await api(id, action);
    expect(response.status).toBe(503);
    const body = await response.text(); expect(body).toContain('历史文字服务已停用'); expect(body).toContain('火山预设');
    expect(body).not.toContain(env.AI_TEXT_API_KEY);
    const current = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id)!;
    for (const key of ['title_zh', 'summary_zh', 'content_zh', 'title_en', 'summary_en', 'content_en', 'version', 'status']) expect(current[key]).toBe(original[key]);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('blocks retired new image calls without changing cover, version, old image records or R2 objects', async () => {
    const id = fixture(), imageURL = 'https://media.example.com/cms/existing.png';
    db.sqlite.prepare('UPDATE ai_contents SET image=? WHERE id=?').run(imageURL, id);
    db.sqlite.prepare('INSERT INTO ai_images(content_id,url,r2_key,prompt) VALUES(?,?,?,?)').run(id, imageURL, 'cms/existing.png', JSON.stringify({ schema: 'guoyi-ai-image-v1', source: 'chatgpt_manual', prompt: '合成历史配图' }));
    env.R2.objects.set('cms/existing.png', new Uint8Array([1, 2, 3]));
    const images = db.sqlite.prepare('SELECT * FROM ai_images').all();
    const response = await api(id, 'image', { prompt: '合成弹簧图', idempotency_key: 'synthetic_retired_operation' });
    expect(response.status).toBe(503); expect(await response.text()).toContain('历史图片服务已停用');
    expect(db.sqlite.prepare('SELECT image,version FROM ai_contents WHERE id=?').get(id)).toMatchObject({ image: imageURL, version: 1 });
    expect(db.sqlite.prepare('SELECT * FROM ai_images').all()).toEqual(images);
    expect(env.R2.objects.get('cms/existing.png')).toEqual(new Uint8Array([1, 2, 3]));
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each(['process', 'image'])('also blocks the DNS-root-dot official hostname for %s, even with a generic image adapter', async action => {
    const id = fixture();
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify({ ...retired, text_base_url: 'https://API.OPENAI.COM./v1', image_base_url: 'https://api.openai.com./v1', image_adapter: 'compatible' }));
    const response = await api(id, action, action === 'image' ? { prompt: '合成弹簧图', idempotency_key: 'synthetic_dot_hostname' } : {});
    expect(response.status).toBe(503); expect(await response.text()).toContain('服务已停用');
    expect(providerFetch).not.toHaveBeenCalled();
    expect(db.sqlite.prepare('SELECT status,version FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'draft', version: 1 });
  });

  it.each(['approved', 'scheduled'])('rejects a retired new image without invalidating %s human review or schedules', async status => {
    const id = fixture();
    expect((await api(id, 'submit_review')).status).toBe(200);
    expect((await api(id, 'approve', { acknowledge_warnings: true })).status).toBe(200);
    if (status === 'scheduled') expect((await api(id, 'schedule', { scheduled_at: new Date(Date.now() + 86400000).toISOString() })).status).toBe(200);
    const content = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id);
    const schedules = db.sqlite.prepare('SELECT * FROM ai_schedules WHERE content_id=?').all(id);
    const reviews = db.sqlite.prepare('SELECT * FROM ai_reviews WHERE content_id=?').all(id);
    const response = await api(id, 'image', { prompt: '合成弹簧图', idempotency_key: 'synthetic_preserve_review' });
    expect(response.status).toBe(503);
    expect(db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id)).toEqual(content);
    expect(db.sqlite.prepare('SELECT * FROM ai_schedules WHERE content_id=?').all(id)).toEqual(schedules);
    expect(db.sqlite.prepare('SELECT * FROM ai_reviews WHERE content_id=?').all(id)).toEqual(reviews);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_tasks WHERE content_id=?').get(id)?.n).toBe(0);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('replays a completed historical image request before the retired-service guard without a new call or task', async () => {
    const id = fixture(), config = await readConfig(env), prompt = '合成旧已完成配图';
    const idempotency_key = 'synthetic_completed_history', operation_token = 'synthetic-old-operation';
    const request = { prompt, content_id: id, version: 1, image_config: { image_model: config.image_model, image_base_url: config.image_base_url, image_adapter: config.image_adapter || 'compatible', image_size: config.image_size || 'auto', image_quality: config.image_quality || 'auto', image_format: config.image_format || 'png' } };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(request)));
    const request_fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    const image = { key: 'cms/completed-historical.png', url: 'https://media.example.com/cms/completed-historical.png' };
    db.sqlite.prepare('UPDATE ai_contents SET version=2,image=? WHERE id=?').run(image.url, id);
    db.sqlite.prepare("INSERT INTO ai_tasks(content_id,type,status,model,version,input_snapshot,output_snapshot) VALUES(?,'image','completed',?,1,?,?)").run(id, config.image_model, JSON.stringify({ ...request, idempotency_key, request_fingerprint, operation_token }), JSON.stringify(image));
    const before = db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id);
    const response = await api(id, 'image', { prompt, idempotency_key });
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ success: true, replayed: true, task_status: 'completed', version: 2, ...image });
    expect(db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id)).toEqual(before);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_tasks WHERE content_id=?').get(id)?.n).toBe(1);
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('still allows complete manually written English to enter and pass human review without AI', async () => {
    const id = fixture();
    expect((await api(id, 'submit_review')).status).toBe(200);
    expect((await api(id, 'approve', { acknowledge_warnings: true })).status).toBe(200);
    expect(db.sqlite.prepare('SELECT status,reviewed_version,version FROM ai_contents WHERE id=?').get(id)).toMatchObject({ status: 'approved', reviewed_version: 1, version: 1 });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('does not rewrite configuration or guess providers from model IDs or similar hosts', () => {
    const ark: ServiceConfig = { ...retired, text_base_url: 'https://ark.cn-beijing.volces.com/api/v3', image_base_url: 'https://ark.cn-beijing.volces.com/api/v3', text_model: 'ep-synthetic-text', image_model: 'ep-synthetic-image', image_adapter: 'volcengine' };
    const before = structuredClone(ark);
    expect(() => assertActiveAIService(ark, 'text')).not.toThrow(); expect(() => assertActiveAIService(ark, 'image')).not.toThrow();
    expect(ark).toEqual(before);
    expect(() => assertActiveAIService({ ...ark, text_base_url: 'https://api.openai.com.example.org/v1' }, 'text')).not.toThrow();
    expect(() => assertActiveAIService({ ...ark, image_adapter: 'openai' }, 'image')).toThrow('历史图片服务已停用');
    expect(providerFetch).not.toHaveBeenCalled();
  });
});
