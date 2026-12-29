import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import { DEFAULT_SCHEDULE, type ServiceConfig } from '../functions/_shared/ai-content-ai';
import type { AIContentEnv, ContentRow } from '../functions/_shared/ai-content';
import { applyVolcengineImagePreset } from '../frontend/src/lib/aiImageProviders';
import { applyVolcengineTextPreset } from '../frontend/src/lib/aiServiceProviders';
import * as newsDetail from '../functions/api/cms/news/[id]';

const root = 'https://ark.cn-beijing.volces.com/api/v3';
const temporaryURL = 'https://synthetic-image.example.com/generated.png?signature=synthetic-download-signature';
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
const generated = {
  title_zh: '合成弹簧材料测试文章', summary_zh: '用于软件测试的材料说明。', content_zh: '合成测试材料 SUS304，2 mm。\n\n参考 https://example.com/materials。',
  title_en: 'Synthetic spring material test article', summary_en: 'Material guidance for software testing.', content_en: 'Synthetic test material: SUS304, 2 mm.\n\nSee https://example.com/materials.',
  category_zh: '技术文章', image_prompt: '合成弹簧概念示意图，不是企业实拍', warnings: ['合成测试文章不得用于生产发布'],
};
let db: SQLiteD1, r2: ReturnType<typeof fakeR2>, env: AIContentEnv, token: string;
const row = (id: number) => db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id) as unknown as ContentRow;

function api(path: string, method = 'GET', body?: unknown, authenticated = true) {
  return handleAIContent(new Request(`https://guoyisprings.com/api/admin/ai-content${path}`, {
    method, headers: { ...(authenticated ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}
function presets(): ServiceConfig {
  return applyVolcengineTextPreset(applyVolcengineImagePreset({
    text_model: '', text_base_url: '', image_model: '', image_base_url: '', schedule: { ...DEFAULT_SCHEDULE },
  }));
}
function fixture() {
  return Number(db.sqlite.prepare("INSERT INTO ai_contents(title_zh,content_zh,category_zh,category_en,image_prompt,status) VALUES(?,?,?,'Technical Article',?,'draft')")
    .run('原始合成标题', '原始合成正文', '技术文章', '合成概念图').lastInsertRowid);
}
function preventNetwork() {
  return vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected real network request in synthetic Ark workflow'));
}

beforeEach(async () => {
  db = new SQLiteD1(); db.migrate(); r2 = fakeR2();
  env = { DB: db.asD1(), R2: r2 as unknown as R2Bucket, R2_PUBLIC_URL: 'https://media.example.com',
    ADMIN_JWT_SECRET: 'synthetic-ark-workflow-jwt', CONTENT_SOURCE_ENCRYPTION_KEY: '55'.repeat(32),
    AI_TEXT_API_KEY: 'synthetic-ark-workflow-text-secret', AI_IMAGE_API_KEY: 'synthetic-ark-workflow-image-secret' };
  token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { db.close(); vi.restoreAllMocks(); });

describe('Ark service configuration and full publication workflow', () => {
  it('requires admin authentication for config and generation without calling AI or changing data', async () => {
    const spy = preventNetwork(), id = fixture();
    expect((await api('/config', 'GET', undefined, false)).status).toBe(401);
    expect((await api('/config', 'PUT', presets(), false)).status).toBe(401);
    expect((await api(`/${id}/action`, 'POST', { action: 'process', version: 1 }, false)).status).toBe(401);
    expect((await api(`/${id}/action`, 'POST', { action: 'image', version: 1, prompt: '合成', idempotency_key: 'unauthorized-synthetic' }, false)).status).toBe(401);
    expect(spy).not.toHaveBeenCalled(); expect(row(id).version).toBe(1);
  });

  it('reports exact model/address gaps and saves presets without calling paid generation or storing secrets', async () => {
    const spy = preventNetwork();
    const before = await (await api('/config')).json();
    expect(before).toMatchObject({ text_configured: false, image_configured: false });
    expect(before.text_config_missing).toEqual(['文本模型', '文本API地址']);
    expect(before.image_config_missing).toEqual(['图片模型', '图片API地址']);
    const saved = await api('/config', 'PUT', presets()); expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ success: true, text_configured: true, image_configured: true });
    const current = await (await api('/config')).json();
    expect(current).toMatchObject({ text_model: 'doubao-seed-2-2-turbo-261215', image_model: 'doubao-seedream-5-5-261028',
      text_base_url: root, image_base_url: root, text_config_missing: [], image_config_missing: [], schedule: { enabled: false } });
    expect(JSON.stringify(current)).not.toContain(env.AI_TEXT_API_KEY);
    expect(JSON.stringify(current)).not.toContain(env.AI_IMAGE_API_KEY);
    const stored = db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json as string;
    expect(stored).not.toContain(env.AI_TEXT_API_KEY); expect(stored).not.toContain(env.AI_IMAGE_API_KEY);
    expect(spy).not.toHaveBeenCalled();
  });

  it('imports a Word original, organizes bilingual text, stores one generated image in R2 and publishes only after human review', async () => {
    const spy = preventNetwork();
    expect((await api('/config', 'PUT', presets())).status).toBe(200);
    const lines = ['标题：原始合成弹簧资料', '分类：技术文章', '摘要：原始合成摘要', '正文：合成测试材料 SUS304，2 mm。'];
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
    const original = zipSync({ 'word/document.xml': strToU8(xml) });
    const form = new FormData(); form.append('file', new File([original], 'synthetic-ark-workflow.docx'));
    const imported = await handleAIContent(new Request('https://guoyisprings.com/api/admin/ai-content/import', {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form,
    }), env);
    expect(imported.status).toBe(200); const id = (await imported.json()).id;
    const sourceId = row(id).source_id;
    const sourceBefore = db.sqlite.prepare('SELECT * FROM content_sources WHERE id=?').get(sourceId!);
    expect(spy).not.toHaveBeenCalled();
    spy.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === `${root}/chat/completions`) {
        const payload = JSON.parse(init!.body as string);
        expect(payload).toMatchObject({ model: 'doubao-seed-2-2-turbo-261215', thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
        expect(init!.headers).toMatchObject({ Authorization: `Bearer ${env.AI_TEXT_API_KEY}` });
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(generated) } }] });
      }
      if (url === `${root}/images/generations`) {
        const payload = JSON.parse(init!.body as string);
        expect(payload).toMatchObject({ model: 'doubao-seedream-5-5-261028', size: '2K', response_format: 'url', output_format: 'jpeg', background: 'opaque', stream: false, watermark: true });
        expect(payload).not.toHaveProperty('thinking'); expect(payload).not.toHaveProperty('n');
        expect(payload).not.toHaveProperty('layer_decomposition'); expect(payload).not.toHaveProperty('image');
        expect(init!.headers).toMatchObject({ Authorization: `Bearer ${env.AI_IMAGE_API_KEY}` });
        return Response.json({ data: [{ url: temporaryURL }] });
      }
      if (url === temporaryURL) {
        expect(new Headers(init?.headers).has('Authorization')).toBe(false);
        return new Response(png, { headers: { 'Content-Type': 'image/png' } });
      }
      throw new Error(`Unexpected synthetic network route: ${url}`);
    });
    expect((await api(`/${id}/action`, 'POST', { action: 'process', version: 1 })).status).toBe(200);
    expect(row(id)).toMatchObject({ ...generated, warnings: expect.any(String), version: 2, status: 'draft', reviewed_version: null });
    expect((await api(`/${id}/action`, 'POST', { action: 'publish_now', version: 2 })).status).toBe(409);
    expect((await api(`/${id}/action`, 'POST', { action: 'image', version: 2, prompt: generated.image_prompt, idempotency_key: 'synthetic-complete-image' })).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(3);
    const current = row(id); expect(current).toMatchObject({ version: 3, status: 'draft', reviewed_version: null });
    expect(current.image).toMatch(/^https:\/\/media\.example\.com\//); expect(current.image).not.toContain('signature');
    const image = db.sqlite.prepare('SELECT * FROM ai_images WHERE content_id=?').get(id) as any;
    expect(r2.objects.get(image.r2_key)).toEqual(png);
    expect((await api(`/${id}/action`, 'POST', { action: 'publish_now', version: 3 })).status).toBe(409);
    expect((await api(`/${id}/action`, 'POST', { action: 'submit_review', version: 3 })).status).toBe(200);
    expect((await api(`/${id}/action`, 'POST', { action: 'approve', version: 3, acknowledge_warnings: true })).status).toBe(200);
    expect((await api(`/${id}/action`, 'POST', { action: 'publish_now', version: 3 })).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(3);
    const news = db.sqlite.prepare('SELECT * FROM news WHERE ai_content_id=?').get(id) as any;
    expect(news).toMatchObject({ title_zh: generated.title_zh, title_en: generated.title_en, image: current.image, published: 1 });
    for (const host of ['guoyisprings.com', 'guoyisprings.cn']) {
      const origin = `https://${host}`;
      const response = await newsDetail.onRequestGet({ env, request: new Request(`${origin}/api/cms/news/${news.id}`, { headers: { Origin: origin } }), params: { id: String(news.id) } } as never);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ title_zh: generated.title_zh, title_en: generated.title_en, image: current.image });
    }
    expect(db.sqlite.prepare('SELECT * FROM content_sources WHERE id=?').get(sourceId!)).toEqual(sourceBefore);
    const downloaded = await api(`/sources/${sourceId}`); expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(original);
    const snapshots = JSON.stringify(db.sqlite.prepare('SELECT input_snapshot,output_snapshot FROM ai_tasks WHERE content_id=?').all(id));
    expect(snapshots).not.toContain(env.AI_TEXT_API_KEY); expect(snapshots).not.toContain(env.AI_IMAGE_API_KEY); expect(snapshots).not.toContain('synthetic-download-signature');
  });

  it('keeps a fully saved model/address configuration unready until runtime secrets are present', async () => {
    delete env.AI_TEXT_API_KEY; delete env.AI_IMAGE_API_KEY;
    const spy = preventNetwork(); const saved = await api('/config', 'PUT', presets()); expect(saved.status).toBe(200);
    const view = await (await api('/config')).json();
    expect(view.text_config_missing).toEqual(['AI_TEXT_API_KEY（Cloudflare服务端密钥）']);
    expect(view.image_config_missing).toEqual(['AI_IMAGE_API_KEY（Cloudflare服务端密钥）']);
    expect(view.text_configured).toBe(false); expect(view.image_configured).toBe(false);
    const id = fixture();
    expect((await api(`/${id}/action`, 'POST', { action: 'process', version: 1 })).status).toBe(503);
    expect(spy).not.toHaveBeenCalled();
  });
});
