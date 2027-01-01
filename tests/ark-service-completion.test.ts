import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import {
  configView, configuredService, DEFAULT_SCHEDULE, generateImage, generateText,
  generateTranslation, publicBaseURL, readConfig, validateConfig, VOLCENGINE_IMAGE_BASE_URL,
  type ServiceConfig,
} from '../functions/_shared/ai-content-ai';
import { ContentError, type AIContentEnv, type ContentRow } from '../functions/_shared/ai-content';

// No live credentials, services or calls: every test installs a fail-closed mock.
const root = VOLCENGINE_IMAGE_BASE_URL;
const textModel = 'doubao-seed-2-2-turbo-261215';
const imageModel = 'doubao-seedream-5-5-261028';
const textKey = 'synthetic-ark-text-key';
const imageKey = 'synthetic-ark-image-key';
const signedURL = 'https://synthetic.tos-cn-beijing.volces.com/image.png?signature=synthetic-url-signature&token=synthetic-url-token';
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
const chinese = { title_zh: '合成弹簧材料', summary_zh: '合成测试摘要', content_zh: '合成正文 SUS304，2 mm。' };
const english = { title_en: 'Synthetic spring materials', summary_en: 'Synthetic summary.', content_en: 'Synthetic SUS304 body, 2 mm. See https://example.com/materials?lang=en#section.' };
const empty: ServiceConfig = { text_model: '', text_base_url: '', image_model: '', image_base_url: '', schedule: DEFAULT_SCHEDULE };
const complete: ServiceConfig = { ...empty, text_model: textModel, text_base_url: root, image_model: imageModel, image_base_url: root, image_adapter: 'volcengine' };
let db: SQLiteD1, env: AIContentEnv, r2: ReturnType<typeof fakeR2>, token: string;
let fetchMock: ReturnType<typeof vi.spyOn<typeof globalThis, 'fetch'>>;

function persist(value: unknown) {
  db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify(value));
}
function configure() {
  env.AI_TEXT_API_KEY = textKey; env.AI_IMAGE_API_KEY = imageKey;
  env.AI_TEXT_MODEL = textModel; env.AI_IMAGE_MODEL = imageModel;
  env.AI_TEXT_BASE_URL = root; env.AI_IMAGE_BASE_URL = root;
  persist({ image_adapter: 'volcengine' });
}
function chat(fields: unknown = english, extra: Record<string, unknown> = {}) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: typeof fields === 'string' ? fields : JSON.stringify(fields) }, ...extra }] });
}
async function api(path: string, method = 'GET', body?: unknown) {
  return handleAIContent(new Request(`https://guoyisprings.com/api/admin/ai-content${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}
function fixture(fields: Record<string, unknown> = {}) {
  const values = { ...chinese, ...english, category_zh: '技术文章', category_en: 'Technical Article', status: 'draft', ...fields };
  return Number(db.sqlite.prepare(`INSERT INTO ai_contents(${Object.keys(values).join(',')}) VALUES(${Object.keys(values).map(() => '?').join(',')})`).run(...Object.values(values) as never[]).lastInsertRowid);
}
const row = (id: number) => db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id) as unknown as ContentRow;
const task = (id: number) => db.sqlite.prepare('SELECT * FROM ai_tasks WHERE content_id=? ORDER BY id DESC LIMIT 1').get(id) as any;
async function failure(run: () => Promise<unknown>): Promise<ContentError> {
  try { await run(); }
  catch (error) { expect(error).toBeInstanceOf(ContentError); return error as ContentError; }
  throw new Error('Expected synthetic service failure');
}

beforeEach(async () => {
  fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected fetch: closed synthetic test'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  db = new SQLiteD1(); db.migrate(); r2 = fakeR2();
  env = { DB: db.asD1(), R2: r2 as unknown as R2Bucket, ADMIN_JWT_SECRET: 'synthetic-ark-jwt-key', R2_PUBLIC_URL: 'https://media.example.com' };
  token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
});
afterEach(() => { db.close(); vi.restoreAllMocks(); });

describe('Ark configuration diagnostics and exact public roots', () => {
  it('GET adds exact ordered text missing fields while retaining existing view fields and not choosing paid models', async () => {
    const result = await api('/config'); expect(result.status).toBe(200);
    const view = await result.json();
    expect(view).toMatchObject({ ...empty, text_configured: false, image_configured: false, source_configured: false,
      r2_configured: true, adapter: 'openai-compatible', automatic_topics_enabled: false });
    expect(view.text_config_missing).toEqual(['AI_TEXT_API_KEY（Cloudflare服务端密钥）', '文本模型', '文本API地址']);
    expect(view.image_config_missing).toEqual(['AI_IMAGE_API_KEY（Cloudflare服务端密钥）', '图片模型', '图片API地址']);
    expect(JSON.stringify(view)).not.toContain(env.ADMIN_JWT_SECRET);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['AI_TEXT_API_KEY', 'AI_TEXT_API_KEY（Cloudflare服务端密钥）'],
    ['AI_TEXT_MODEL', '文本模型'], ['AI_TEXT_BASE_URL', '文本API地址'],
  ] as const)('GET and configuredService identify only missing %s, treating whitespace as absent', async (field, label) => {
    configure(); env[field] = ' \t\n';
    const view = await (await api('/config')).json();
    expect(view.text_configured).toBe(false); expect(view.text_config_missing).toEqual([label]);
    const config = await readConfig(env);
    expect(() => configuredService(config, env, 'text')).toThrow(`AI 文本服务未配置密钥、模型或地址：${label}`);
    expect(JSON.stringify(view)).not.toContain(textKey); expect(fetchMock).not.toHaveBeenCalled();
  });

  it('whitespace image Secret is absent without changing image diagnostic labels', () => {
    const view = configView(complete, { ...env, AI_IMAGE_API_KEY: ' \t', AI_TEXT_API_KEY: textKey });
    expect(view.image_config_missing).toEqual(['AI_IMAGE_API_KEY（Cloudflare服务端密钥）']);
    expect(view.image_configured).toBe(false);
    expect(() => configuredService(complete, { ...env, AI_IMAGE_API_KEY: '\n' }, 'image')).toThrow('AI 图片服务未配置：AI_IMAGE_API_KEY（Cloudflare服务端密钥）');
  });

  it.each(['/chat/completions', '/images/generations', '/responses'])('normalizes env and D1 official %s endpoint with optional trailing slash', async path => {
    configure(); env.AI_TEXT_BASE_URL = `${root}${path}/`; env.AI_IMAGE_BASE_URL = `${root}${path}`;
    expect(await readConfig(env)).toMatchObject({ text_base_url: root, image_base_url: root });
    persist({ text_base_url: `${root}${path}`, image_base_url: `${root}${path}/`, image_adapter: 'volcengine' });
    const config = await readConfig(env);
    expect(config).toMatchObject({ text_base_url: root, image_base_url: root });
    expect(configuredService({ ...complete, text_base_url: `${root}${path}/` }, env, 'text').base).toBe(root);
    expect(configuredService({ ...complete, image_base_url: `${root}${path}/` }, env, 'image').base).toBe(root);
    const view = await (await api('/config')).json();
    expect(view).toMatchObject({ text_configured: true, text_config_missing: [], image_configured: true, image_config_missing: [] });
    expect(JSON.stringify(view)).not.toContain(textKey); expect(JSON.stringify(view)).not.toContain(imageKey);
  });

  it.each(['/chat/completions', '/images/generations', '/responses'])('PUT persists canonical official %s roots but never credentials', async path => {
    configure();
    const result = await api('/config', 'PUT', { text_model: textModel, image_model: imageModel,
      text_base_url: `${root}${path}/`, image_base_url: `${root}${path}`, image_adapter: 'volcengine' });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ success: true, text_base_url: root, image_base_url: root, text_config_missing: [] });
    const saved = String(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()?.config_json);
    expect(JSON.parse(saved)).toMatchObject({ text_base_url: root, image_base_url: root });
    expect(saved).not.toContain(textKey); expect(saved).not.toContain(imageKey); expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    'http://ark.cn-beijing.volces.com/api/v3/chat/completions',
    'https://synthetic-user:synthetic-password@ark.cn-beijing.volces.com/api/v3/responses',
    `${root}/chat/completions?api_key=synthetic-secret`, `${root}/images/generations#synthetic-secret`,
    `${root}/responses?`, `${root}/responses#`, 'https://ark.cn-beijing.volces.com:8443/api/v3/chat/completions',
    'https://127.0.0.1/api/v3/chat/completions', 'https://localhost/api/v3/chat/completions',
  ])('rejects unsafe root without leaking or saving it: %s', async value => {
    configure();
    expect(() => publicBaseURL(value)).toThrow(ContentError);
    const result = await api('/config', 'PUT', { text_base_url: value }); expect(result.status).toBe(400);
    expect(await result.text()).not.toContain('synthetic-secret');
    env.AI_TEXT_BASE_URL = value;
    expect(await readConfig(env)).toMatchObject({ text_base_url: '' });
    persist({ text_base_url: value });
    expect(await readConfig(env)).toMatchObject({ text_base_url: '' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    'https://ark.cn-beijing.volces.com.evil.example/api/v3/chat/completions',
    'https://other.example.com/api/v3/images/generations',
    `${root}/chat/completions/extra`, `${root}/responses-other`, `${root}/images/generations//`,
    'https://ark.cn-beijing.volces.com/api/v4/responses',
  ])('does not rewrite similar hosts or nonexact paths: %s', async value => {
    expect(publicBaseURL(value)).toBe(value.replace(/\/$/, ''));
    configure();
    const result = await api('/config', 'PUT', { image_base_url: value });
    expect(result.status).toBe(400); expect(await result.text()).toContain('火山引擎图片模式须使用');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['AI_TEXT_API_KEY', 'AI_IMAGE_API_KEY', 'api_key', 'key', 'secret', 'text_api_key', 'image_api_key'])('PUT rejects arbitrary credential field %s', async field => {
    const original = db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get();
    expect((await api('/config', 'PUT', { [field]: 'synthetic-not-for-d1' })).status).toBe(400);
    expect(db.sqlite.prepare('SELECT config_json FROM ai_config WHERE id=1').get()).toEqual(original);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['text_model', imageModel, 'Seedream 是图片模型'], ['text_model', 'doubao-seedream-4-0-250828', 'Seedream 是图片模型'],
    ['image_model', textModel, 'Doubao Seed 是文本模型'], ['image_model', 'doubao-seed-2.0-pro-260215', 'Doubao Seed 是文本模型'],
    ['image_model', 'doubao-seed-1-6-250615', 'Doubao Seed 是文本模型'],
  ] as const)('rejects known model type mixup %s=%s during PUT and runtime', async (field, model, hint) => {
    configure();
    const result = await api('/config', 'PUT', { [field]: model }); expect(result.status).toBe(400);
    expect(await result.text()).toContain(hint);
    const config = { ...complete, [field]: model };
    expect(() => configuredService(config, env, field === 'text_model' ? 'text' : 'image')).toThrow(hint);
    persist(config);
    const id = fixture();
    expect((await api(`/${id}/action`, 'POST', { action: field === 'text_model' ? 'translate' : 'image', version: 1, prompt: '合成提示' })).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not infer ep- endpoint types or select any default model', async () => {
    configure();
    expect(validateConfig({ text_model: 'ep-synthetic-text', image_model: 'ep-synthetic-image' }, complete)).toMatchObject({ text_model: 'ep-synthetic-text', image_model: 'ep-synthetic-image' });
    expect(configuredService({ ...complete, text_model: 'ep-synthetic-text' }, env, 'text').model).toBe('ep-synthetic-text');
    persist({}); delete env.AI_TEXT_MODEL; delete env.AI_IMAGE_MODEL;
    expect(await readConfig(env)).toMatchObject({ text_model: '', image_model: '', image_adapter: 'compatible' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('PUT keeps Seedream PNG/JPEG and transparent-PNG constraints', async () => {
    configure();
    expect((await api('/config', 'PUT', { image_format: 'webp' })).status).toBe(400);
    expect((await api('/config', 'PUT', { image_format: 'jpeg', image_background: 'transparent' })).status).toBe(400);
    expect((await api('/config', 'PUT', { image_format: 'png', image_background: 'transparent' })).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Ark positive Chat and image paths without migration or repeated billing', () => {
  it.each(['process', 'translate'])('%s uses canonical Chat endpoint, JSON, Bearer, redirect:manual and disabled thinking', async action => {
    configure(); env.AI_TEXT_BASE_URL = `${root}/responses/`;
    fetchMock.mockResolvedValueOnce(chat({ ...chinese, ...english, category_zh: '技术文章' }));
    const id = fixture();
    const result = await api(`/${id}/action`, 'POST', { action, version: 1 }); expect(result.status).toBe(200);
    expect(row(id)).toMatchObject({ ...chinese, ...english, version: 2, status: 'draft', reviewed_version: null });
    const [url, init] = fetchMock.mock.calls[0]; expect(url).toBe(`${root}/chat/completions`);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { Authorization: `Bearer ${textKey}`, 'Content-Type': 'application/json' } });
    const payload = JSON.parse(String(init?.body));
    expect(payload).toMatchObject({ model: textModel, thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
    expect(payload.messages).toHaveLength(2); expect(payload).not.toHaveProperty('input');
    expect(JSON.stringify(payload)).not.toContain(textKey); expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(task(id)).toMatchObject({ status: 'completed', type: action });
  });

  it('ep- text endpoint also disables thinking on the official root', async () => {
    configure(); fetchMock.mockResolvedValueOnce(chat());
    const result = await generateTranslation(env, { ...complete, text_model: 'ep-synthetic-text' }, chinese);
    expect(result.fields).toEqual(english);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ model: 'ep-synthetic-text', thinking: { type: 'disabled' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('single nonstreaming image URL is downloaded immediately into R2 and completed idempotency replay makes no new calls', async () => {
    configure(); env.AI_IMAGE_BASE_URL = `${root}/images/generations/`;
    fetchMock.mockResolvedValueOnce(Response.json({ data: [{ url: signedURL }], usage: { generated_images: 1 } }))
      .mockResolvedValueOnce(new Response(png));
    const id = fixture(), body = { action: 'image', version: 1, prompt: '合成弹簧概念图', idempotency_key: 'ark_synthetic_image_key' };
    const first = await api(`/${id}/action`, 'POST', body); expect(first.status).toBe(200);
    const result = await first.json(); expect(result.url).toMatch(/^https:\/\/media\.example\.com\/cms\//);
    expect(r2.objects.get(result.key)).toEqual(png); expect(row(id)).toMatchObject({ image: result.url, version: 2, status: 'draft', reviewed_version: null });
    expect(fetchMock.mock.calls[0][0]).toBe(`${root}/images/generations`);
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ model: imageModel, output_format: 'png', stream: false, response_format: 'url', size: '2K' });
    for (const unsupported of ['thinking', 'image', 'layer_decomposition', 'sequential_image_generation', 'n']) expect(payload).not.toHaveProperty(unsupported);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual', headers: { Authorization: `Bearer ${imageKey}` } });
    expect(fetchMock.mock.calls[1][0]).toBe(signedURL); expect(fetchMock.mock.calls[1][1]?.headers).toBeUndefined();
    expect(fetchMock.mock.calls[1][1]?.redirect).toBe('manual');
    expect((await api(`/${id}/action`, 'POST', body)).status).toBe(200); expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(db.sqlite.prepare('SELECT COUNT(*) n FROM ai_images WHERE content_id=?').get(id)?.n).toBe(1);
    expect(task(id).output_snapshot).not.toContain('synthetic-url-signature');
  });
});

const errors = [
  [401, 'AuthenticationError', 'API Key 无效'], [403, 'OperationDenied.ServiceOverdue', '欠费'], [403, 'AccountOverdueError', '欠费'],
  [403, 'OperationDenied.ServiceNotOpen', '尚未开通'], [404, 'ModelNotOpen', '尚未开通'], [403, 'AccessDenied', '访问权限'],
  [404, 'InvalidEndpointOrModel.NotFound', '不存在'], [404, 'InvalidEndpointOrModel.ModelIDAccessDisabled', 'ep-id'],
  [400, 'MissingParameter.Messages', '参数无效'], [400, 'InvalidParameter', '参数无效'],
  [429, 'RateLimitExceeded.EndpointRPMExceeded', '限流'], [429, 'QuotaExceeded', '额度'],
  [429, 'SetLimitExceeded', '用量上限'], [429, 'RequestBurstTooFast', '限流'],
  [400, 'InputTextSensitiveContentDetected', '安全检查'], [400, 'OutputTextRiskDetection', '安全检查'],
  [400, 'InvalidEndpoint.ClosedEndpoint', '已关闭'], [500, 'InternalServiceError', '暂不可用'],
] as const;

describe('Ark safe text diagnostics and no automatic retries', () => {
  it.each([301, 302, 303, 307, 308])('refuses HTTP %s text redirects without forwarding credentials, retrying or overwriting English', async status => {
    configure();
    fetchMock.mockResolvedValueOnce(new Response(`${textKey} ${signedURL}`, { status, headers: { Location: `https://redirect.example.test/private?secret=${textKey}` } }));
    const id = fixture({ status: 'scheduled', reviewed_version: 1, reviewed_by: 1, reviewed_at: '2027-01-01T00:00:00.000Z', scheduled_at: '2027-01-02T00:00:00.000Z' }), before = row(id);
    const result = await api(`/${id}/action`, 'POST', { action: 'translate', version: 1 });
    expect(result.status).toBe(502);
    const error = await result.text();
    expect(error).toContain(`HTTP ${status}`); expect(error).toContain('已阻止跳转');
    expect(error).not.toContain(textKey); expect(error).not.toContain('redirect.example.test');
    expect(task(id).error).toContain('未自动重试'); expect(task(id).output_snapshot || '').not.toContain(textKey);
    expect(row(id)).toMatchObject({ ...chinese, ...english, version: before.version, status: 'failed' });
    expect(row(id)).toMatchObject({ reviewed_version: null, reviewed_by: null, reviewed_at: null, scheduled_at: null });
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(fetchMock.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it('refuses an image API redirect even with a plausible image response, without downloading or repeating generation', async () => {
    configure();
    fetchMock.mockResolvedValueOnce(Response.json({ data: [{ url: signedURL }] }, { status: 307, headers: { Location: signedURL } }));
    const error = await failure(() => generateImage(env, complete, '合成概念图'));
    expect(error.message).toContain('已阻止跳转'); expect(error.message).toContain('计费结果未知');
    expect(error.message).not.toContain('signature'); expect(error.outputSnapshot || '').not.toContain(imageKey);
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(fetchMock.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it.each(errors)('HTTP %s %s returns safe diagnosis and nonsecret troubleshooting identifiers', async (status, code, hint) => {
    configure();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code, message: `${textKey} Bearer synthetic-other-secret ${signedURL}` } }, { status, headers: { 'x-request-id': 'synthetic-request-123' } }));
    const error = await failure(() => generateTranslation(env, complete, chinese));
    expect(error.status).toBe(502); expect(error.message).toContain(`HTTP ${status}`); expect(error.message).toContain(hint);
    expect(error.message).toContain(`error code: ${code}`); expect(error.message).toContain('request id: synthetic-request-123');
    expect(error.message).not.toContain('ChatGPT');
    for (const secret of [textKey, 'synthetic-other-secret', 'synthetic-url-signature', 'synthetic-url-token']) {
      expect(error.message).not.toContain(secret); expect(error.outputSnapshot).not.toContain(secret);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(fetchMock.mock.calls[0][0]).toBe(`${root}/chat/completions`);
  });

  it.each(errors)('HTTP 200 embedded %s %s fails even alongside a complete article', async (_status, code, hint) => {
    configure();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: code.toUpperCase(), message: `${textKey} ${signedURL} Request ID: synthetic-body-456.` },
      choices: [{ message: { content: JSON.stringify({ ...chinese, ...english }) } }] }));
    const error = await failure(() => generateText(env, complete, { source: null, content: row(fixture()), facts: [] }));
    expect(error.message).toContain(hint); expect(error.message).toContain(code.toUpperCase());
    expect(error.message).toContain('request id: synthetic-body-456');
    expect(error.outputSnapshot).not.toContain(textKey); expect(error.outputSnapshot).not.toContain('synthetic-url-signature');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('structured body request IDs and x-tt-logid are supported without echoing arbitrary provider messages', async () => {
    configure();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'AccessDenied', request_id: 'synthetic-structured-123', message: `private synthetic message ${signedURL}` } }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'UnknownSyntheticCode', message: 'private synthetic message' } }, { status: 503, headers: { 'x-tt-logid': 'synthetic-logid-123' } }));
    const first = await failure(() => generateTranslation(env, complete, chinese));
    expect(first.message).toContain('request id: synthetic-structured-123'); expect(first.message).not.toContain('private');
    const second = await failure(() => generateTranslation(env, complete, chinese));
    expect(second.message).toContain('request id: synthetic-logid-123'); expect(second.message).toContain('UnknownSyntheticCode');
    expect(second.message).not.toContain('private'); expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not echo secrets or signed URLs masquerading as error code or request ID', async () => {
    configure();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: textKey, request_id: signedURL, message: `Request ID: ${textKey}.` } }, { headers: { 'x-request-id': textKey, 'x-tt-logid': signedURL } }));
    const error = await failure(() => generateTranslation(env, complete, chinese));
    expect(error.message).not.toContain('error code:'); expect(error.message).not.toContain('request id:');
    expect(error.message).not.toContain(textKey); expect(error.message).not.toContain('signature');
    expect(error.outputSnapshot).not.toContain(textKey); expect(error.outputSnapshot).not.toContain('synthetic-url-signature');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('HTTP 200 failure atomically leaves all original article fields and version intact', async () => {
    configure(); fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'AccountOverdueError', message: textKey } }));
    const id = fixture(), before = row(id);
    expect((await api(`/${id}/action`, 'POST', { action: 'process', version: 1 })).status).toBe(502);
    expect(row(id)).toMatchObject({ ...chinese, ...english, version: before.version, status: 'failed' });
    expect(task(id)).toMatchObject({ status: 'failed' }); expect(task(id).error).toContain('欠费');
    expect(task(id).output_snapshot).not.toContain(textKey); expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['process', 'translate'])('HTTP non-2xx %s failure is safe in stored tasks and never saves partial output', async action => {
    configure();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'InvalidEndpointOrModel.NotFound', message: `${textKey} ${signedURL}` } }, { status: 404 }));
    const id = fixture();
    expect((await api(`/${id}/action`, 'POST', { action, version: 1 })).status).toBe(502);
    expect(row(id)).toMatchObject({ ...chinese, ...english, version: 1, status: 'failed' });
    expect(task(id).error).toContain('不存在'); expect(task(id).output_snapshot).not.toContain(textKey);
    expect(task(id).output_snapshot).not.toContain('synthetic-url-signature'); expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['length', 'refusal', 'content_filter'])('rejects %s before parsing and fallback translation, retaining only safe evidence', async mode => {
    configure();
    const extra = mode === 'refusal' ? { message: { content: JSON.stringify(chinese), refusal: `${textKey} ${signedURL}` } } : { finish_reason: mode };
    fetchMock.mockResolvedValueOnce(chat(chinese, extra));
    const id = fixture(); const result = await api(`/${id}/action`, 'POST', { action: 'process', version: 1 });
    expect(result.status).toBe(502); expect(await result.text()).toMatch(mode === 'length' ? /截断/ : /拒绝.*安全检查/);
    expect(row(id)).toMatchObject({ ...chinese, ...english, version: 1, status: 'failed' });
    expect(task(id).status).toBe('failed'); expect(task(id).error).toContain('不自动重试');
    expect(task(id).output_snapshot).not.toContain(textKey); expect(task(id).output_snapshot).not.toContain('synthetic-url-signature');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a length finish reason rejects even complete valid JSON and does not overwrite English', async () => {
    configure(); fetchMock.mockResolvedValueOnce(chat(english, { finish_reason: 'length' }));
    const id = fixture(); expect((await api(`/${id}/action`, 'POST', { action: 'translate', version: 1 })).status).toBe(502);
    expect(row(id)).toMatchObject({ ...chinese, ...english, version: 1 }); expect(task(id).error).toContain('文章不完整');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['network', 'read', 'non-json'])('%s failure never retries, changes provider or leaks low-level data', async mode => {
    configure();
    if (mode === 'network') fetchMock.mockRejectedValueOnce(new Error(`${textKey} ${signedURL}`));
    if (mode === 'read') fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new Error(`${textKey} ${signedURL}`)); } })));
    if (mode === 'non-json') fetchMock.mockResolvedValueOnce(new Response(`${textKey} ${signedURL}`));
    const error = await failure(() => generateTranslation(env, complete, chinese)); expect(error.status).toBe(502);
    expect(error.message).not.toContain(textKey); expect(error.message).not.toContain('synthetic-url-signature');
    expect(error.outputSnapshot || '').not.toContain(textKey); expect(error.outputSnapshot || '').not.toContain('synthetic-url-signature');
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(fetchMock.mock.calls[0][0]).toBe(`${root}/chat/completions`);
  });

  it('redacts successful and invalid-article snapshots while preserving nonsensitive actual translation links', async () => {
    configure();
    fetchMock.mockResolvedValueOnce(chat({ ...english, ignored: `${textKey} Bearer synthetic-other-secret ${signedURL}` }))
      .mockResolvedValueOnce(chat(`INVALID ${textKey} ${signedURL}`));
    const translated = await generateTranslation(env, complete, chinese);
    expect(translated.fields.content_en).toBe(english.content_en);
    expect(translated.raw).not.toContain(textKey); expect(translated.raw).not.toContain('synthetic-other-secret');
    expect(translated.raw).not.toContain('synthetic-url-signature');
    const error = await failure(() => generateTranslation(env, complete, chinese));
    expect(error.outputSnapshot).not.toContain(textKey); expect(error.outputSnapshot).not.toContain('synthetic-url-signature');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('HTTP 200 image error behavior stays fail-closed, with no download, R2 output or same-key retry', async () => {
    configure(); fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'ModelNotOpen', message: `${imageKey} ${signedURL}` }, data: [{ url: signedURL }] }));
    const id = fixture(), body = { action: 'image', version: 1, prompt: '合成失败图片', idempotency_key: 'ark_failed_image_key' };
    expect((await api(`/${id}/action`, 'POST', body)).status).toBe(502); expect(task(id).error).toContain('尚未开通');
    expect(task(id).output_snapshot).not.toContain(imageKey); expect(task(id).output_snapshot).not.toContain('synthetic-url-signature');
    expect(r2.objects.size).toBe(0); expect((await api(`/${id}/action`, 'POST', body)).status).toBe(409);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('escaped JSON evidence snapshots stay separate from article fields', () => {
  const credentialURL = 'https://synthetic-url-user:synthetic-url-password@files.example.com/article?signature=synthetic-credential-signature&token=synthetic-credential-token#synthetic-fragment-secret';
  const hashURL = 'https://files.example.com/article#synthetic-hash-secret&token=synthetic-hash-token';
  const secrets = [textKey, 'synthetic-url-signature', 'synthetic-url-token', 'synthetic-url-user', 'synthetic-url-password',
    'synthetic-credential-signature', 'synthetic-credential-token', 'synthetic-fragment-secret', 'synthetic-hash-secret', 'synthetic-hash-token', 'synthetic-bearer-secret'];
  const evidence = `${textKey} Bearer synthetic-bearer-secret ${signedURL} ${credentialURL} ${hashURL}`;
  const unicode = (value: string) => Array.from(value, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  function escapedJSON(value: unknown, full: boolean) {
    let json = JSON.stringify(value).replace(/\//g, '\\/').replace(/&/g, '\\u0026');
    if (full) json = json.replace(/https:/g, '\\u0068ttps\\u003a').replace(/\?/g, '\\u003f')
      .replace(/#/g, '\\u0023').replace(/@/g, '\\u0040').split(textKey).join(unicode(textKey));
    return json;
  }
  function assertSafe(snapshot: string) {
    expect(snapshot).toContain('[redacted]');
    for (const secret of secrets) {
      expect(snapshot).not.toContain(secret); expect(snapshot).not.toContain(unicode(secret));
    }
    expect(snapshot).not.toMatch(/signature=|token=/);
  }

  it.each([400, 200])('HTTP %s Ark error redacts escaped ampersands, credentials, hash and direct Key in stored D1 evidence', async status => {
    configure();
    fetchMock.mockResolvedValueOnce(new Response(escapedJSON({ error: { code: 'InvalidParameter', message: evidence } }, false), { status }));
    const id = fixture(), before = row(id);
    const result = await api(`/${id}/action`, 'POST', { action: 'process', version: 1 });
    expect(result.status).toBe(502); expect(await result.text()).not.toContain(textKey);
    expect(task(id)).toMatchObject({ type: 'process', status: 'failed', version: 1 });
    assertSafe(task(id).output_snapshot);
    for (const field of ['title_zh', 'summary_zh', 'content_zh', 'title_en', 'summary_en', 'content_en', 'version'] as const)
      expect(row(id)[field]).toBe(before[field]);
    expect(fetchMock).toHaveBeenCalledTimes(1); expect(r2.objects.size).toBe(0);
  });

  it.each([400, 200])('HTTP %s Ark error also redacts Unicode-escaped scheme, query/hash, credentials and entire Key', async status => {
    configure();
    fetchMock.mockResolvedValueOnce(new Response(escapedJSON({ error: { code: 'InvalidParameter', message: evidence } }, true), { status }));
    const error = await failure(() => generateTranslation(env, complete, chinese));
    assertSafe(error.outputSnapshot!); expect(error.message).not.toContain(textKey);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('successful nested message.content JSON keeps real article URLs but redacts D1 snapshot (full escapes: %s)', async full => {
    configure();
    const fields = { ...chinese, ...english, content_zh: `${chinese.content_zh} ${signedURL}`, content_en: `${english.content_en} ${signedURL}`, category_zh: '技术文章', image_prompt: evidence };
    const content = escapedJSON(fields, full);
    fetchMock.mockResolvedValueOnce(new Response(escapedJSON({ choices: [{ finish_reason: 'stop', message: { content } }] }, full)));
    const id = fixture();
    expect((await api(`/${id}/action`, 'POST', { action: 'process', version: 1 })).status).toBe(200);
    expect(row(id)).toMatchObject({ content_zh: fields.content_zh, content_en: fields.content_en, version: 2, status: 'draft' });
    expect(row(id).content_en).toContain('https://example.com/materials?lang=en#section');
    expect(task(id)).toMatchObject({ status: 'completed', type: 'process' }); assertSafe(task(id).output_snapshot);
    expect(JSON.parse(task(id).output_snapshot).content_en).toContain('https://example.com/materials?[redacted]');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['length', 'content_filter', 'invalid-fields'] as const)('nested message.content %s failure has safe D1 evidence, original fields/version and no fallback request', async mode => {
    configure();
    const content = escapedJSON({ ...english, image_prompt: evidence }, true);
    fetchMock.mockResolvedValueOnce(new Response(escapedJSON({ choices: [{ finish_reason: mode === 'invalid-fields' ? 'stop' : mode, message: { content } }] }, true)));
    const id = fixture(), before = row(id);
    expect((await api(`/${id}/action`, 'POST', { action: 'process', version: 1 })).status).toBe(502);
    expect(task(id)).toMatchObject({ status: 'failed', type: 'process' }); assertSafe(task(id).output_snapshot);
    for (const field of ['title_zh', 'summary_zh', 'content_zh', 'title_en', 'summary_en', 'content_en', 'version'] as const)
      expect(row(id)[field]).toBe(before[field]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('redacts direct, JSON-escaped, Unicode-escaped and percent-encoded forms of a synthetic special-character Key', async () => {
    configure(); const key = 'synthetic-"key\\with/slash?&'; env.AI_TEXT_API_KEY = ` ${key} `;
    const content = escapedJSON({ ...english, ignored: [env.AI_TEXT_API_KEY, JSON.stringify(key).slice(1, -1), unicode(key), encodeURIComponent(key)] }, false);
    fetchMock.mockResolvedValueOnce(chat(content));
    const translated = await generateTranslation(env, complete, chinese);
    expect(translated.fields).toEqual(english);
    for (const form of [key, JSON.stringify(key).slice(1, -1), unicode(key), encodeURIComponent(key), 'synthetic-', 'with/slash'])
      expect(translated.raw).not.toContain(form);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('redacts malformed non-JSON evidence containing literal escaped URLs instead of exposing a decoded copy', async () => {
    configure(); const raw = `INVALID ${escapedJSON(evidence, true)}`;
    fetchMock.mockResolvedValueOnce(chat(raw));
    const error = await failure(() => generateTranslation(env, complete, chinese));
    assertSafe(error.outputSnapshot!); expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sanitizes multiple embedded JSON layers and JSON property names without changing field output', async () => {
    configure();
    const nested = escapedJSON({ [textKey]: [{ [credentialURL]: escapedJSON({ url: signedURL, fragment: hashURL, message: evidence }, true) }] }, true);
    fetchMock.mockResolvedValueOnce(chat({ ...english, ignored: nested }));
    const translated = await generateTranslation(env, complete, chinese);
    expect(translated.fields).toEqual(english); assertSafe(translated.raw);
    const inner = JSON.parse(JSON.parse(translated.raw).ignored);
    expect(inner['[redacted]']).toHaveLength(1); expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['objects', 'encoded-strings', 'escape-passes'] as const)('hides over-limit %s evidence rather than returning the unredacted string', async mode => {
    configure(); let ignored: unknown = evidence;
    if (mode === 'objects') for (let i = 0; i < 40; i++) ignored = { child: ignored };
    if (mode === 'encoded-strings') for (let i = 0; i < 18; i++) ignored = JSON.stringify(ignored);
    if (mode === 'escape-passes') {
      ignored = '\\u0068ttps://files.example.com/?signature=synthetic-url-signature\\u0026token=synthetic-url-token';
      for (let i = 0; i < 12; i++) ignored = (ignored as string).replace(/\\/g, '\\u005c');
    }
    fetchMock.mockResolvedValueOnce(chat({ ...english, ignored }));
    const translated = await generateTranslation(env, complete, chinese);
    expect(translated.fields).toEqual(english); assertSafe(translated.raw);
    let bounded = JSON.parse(translated.raw).ignored;
    if (mode === 'objects') { while (typeof bounded === 'object') bounded = bounded.child; }
    if (mode === 'encoded-strings') { while (bounded !== '[redacted]') bounded = JSON.parse(bounded); }
    expect(bounded).toBe('[redacted]'); expect(translated.raw).not.toContain('synthetic.tos-cn-beijing');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('hides an over-budget JSON array including its late secret string, while fields remain intact', async () => {
    configure(); fetchMock.mockResolvedValueOnce(chat({ ...english, ignored: [...Array(10001).fill('synthetic safe node'), evidence] }));
    const translated = await generateTranslation(env, complete, chinese);
    expect(translated.fields).toEqual(english); assertSafe(translated.raw);
    expect(JSON.parse(translated.raw).ignored).toBe('[redacted]'); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('non-Ark compatible services retain their wire contract', () => {
  const compatible: ServiceConfig = { ...complete, text_base_url: 'https://text.example.com/v1', text_model: 'synthetic-compatible-text',
    image_base_url: 'https://image.example.com/v1', image_model: 'synthetic-compatible-image', image_adapter: 'compatible' };

  it('text and image use existing endpoints without Ark-only parameters', async () => {
    configure();
    fetchMock.mockResolvedValueOnce(chat()).mockResolvedValueOnce(Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] }));
    expect((await generateTranslation(env, compatible, chinese)).fields).toEqual(english);
    const first = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)); expect(first).not.toHaveProperty('thinking');
    expect(fetchMock.mock.calls[0][0]).toBe('https://text.example.com/v1/chat/completions');
    expect((await generateImage(env, compatible, '合成图')).mime).toBe('image/png');
    expect(fetchMock.mock.calls[1][0]).toBe('https://image.example.com/v1/images/generations');
    expect(Object.keys(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).sort()).toEqual(['model', 'n', 'prompt']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('generic HTTP and HTTP 200 provider error handling is not reinterpreted as Ark diagnostics', async () => {
    configure();
    fetchMock.mockResolvedValueOnce(Response.json({ error: { code: 'AccountOverdueError' } }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'AccountOverdueError' } }));
    expect((await failure(() => generateTranslation(env, compatible, chinese))).message).toBe('AI 服务 HTTP 403');
    expect((await failure(() => generateTranslation(env, compatible, chinese))).message).toBe('AI 缺少英文翻译输出');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('valid compatible JSON marked truncated is rejected rather than saved', async () => {
    configure(); fetchMock.mockResolvedValueOnce(chat(english, { finish_reason: 'length' }));
    expect((await failure(() => generateTranslation(env, compatible, chinese))).message).toContain('截断');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
