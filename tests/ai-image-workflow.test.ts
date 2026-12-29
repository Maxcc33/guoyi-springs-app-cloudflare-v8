import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import { handleAIContent } from '../functions/_shared/ai-content-api';
import type { AIContentEnv, ContentRow } from '../functions/_shared/ai-content';

const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
let db: SQLiteD1, r2: ReturnType<typeof fakeR2>, env: AIContentEnv, token: string;
const row = (id: number) => db.sqlite.prepare('SELECT * FROM ai_contents WHERE id=?').get(id) as unknown as ContentRow;
const images = (id: number) => db.sqlite.prepare('SELECT * FROM ai_images WHERE content_id=? ORDER BY id').all(id) as any[];
const tasks = (id: number) => db.sqlite.prepare('SELECT * FROM ai_tasks WHERE content_id=? ORDER BY id').all(id) as any[];
function fixture(fields: Record<string, unknown> = {}) {
  const values = { title_zh: '合成弹簧文章', title_en: 'Synthetic title', summary_en: 'Synthetic summary', content_zh: '合成正文', content_en: 'Synthetic body', category_zh: '技术文章', category_en: 'Technical Article', image_prompt: '原提示', status: 'draft', ...fields };
  return Number(db.sqlite.prepare(`INSERT INTO ai_contents(${Object.keys(values).join(',')}) VALUES(${Object.keys(values).map(() => '?').join(',')})`).run(...Object.values(values) as never[]).lastInsertRowid);
}
async function api(id: number, body?: unknown, method = 'POST') {
  return handleAIContent(new Request(`https://guoyisprings.com/api/admin/ai-content/${id}${method === 'POST' ? '/action' : ''}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}
async function uploaded(key = 'cms/manual.png', bytes = png) { await r2.put(key, bytes); return { key, url: `${env.R2_PUBLIC_URL}/${key}` }; }
function configure() { env.AI_IMAGE_API_KEY = 'synthetic-image-secret'; env.AI_IMAGE_MODEL = 'synthetic-image-model'; env.AI_IMAGE_BASE_URL = 'https://ai.example.com/v1'; }
function imageResponse() { return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from(png).toString('base64') }] })); }
function mockImage() { return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => imageResponse()); }
async function waitForFetch(spy: ReturnType<typeof mockImage>) {
  for (let i = 0; i < 100 && !spy.mock.calls.length; i++) await new Promise(resolve => setTimeout(resolve, 1));
  expect(spy).toHaveBeenCalledTimes(1);
}

beforeEach(async () => {
  db = new SQLiteD1(); db.migrate(); r2 = fakeR2();
  env = { DB: db.asD1(), R2: r2 as unknown as R2Bucket, ADMIN_JWT_SECRET: 'synthetic-image-jwt', R2_PUBLIC_URL: 'https://media.example.com' };
  token = await createToken({ id: 1, username: 'admin' }, env.ADMIN_JWT_SECRET);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { db.close(); vi.restoreAllMocks(); });

describe('手工来源图片库和封面安全', () => {
  it('ChatGPT手工入库无API密钥、不设封面、不改变审核/版本/排期/在途任务，重复入库不重复记录', async () => {
    const id = fixture({ status: 'scheduled', reviewed_version: 1, reviewed_by: 'human', reviewed_at: '2026-01-01', scheduled_at: '2030-01-01T00:00:00Z', operation_token: 'existing-token' });
    db.sqlite.prepare("INSERT INTO ai_schedules(content_id,version,status,scheduled_at) VALUES(?,1,'pending','2030-01-01T00:00:00Z')").run(id);
    db.sqlite.prepare("INSERT INTO ai_tasks(content_id,type,status,version,input_snapshot) VALUES(?,'image','running',1,'{}')").run(id);
    const before = row(id), upload = await uploaded(); const fetchSpy = mockImage();
    const body = { action: 'attach_image', version: 1, ...upload, source: 'chatgpt_manual', prompt: '手工提示', library_only: true };
    const response = await api(id, body); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 1, status: 'scheduled', image_id: expect.any(Number), library_only: true });
    expect((await api(id, body)).status).toBe(200); expect(images(id)).toHaveLength(1); expect(row(id)).toEqual(before);
    expect(db.sqlite.prepare('SELECT status FROM ai_schedules WHERE content_id=?').get(id)?.status).toBe('pending');
    expect(tasks(id)[0].status).toBe('running'); expect(fetchSpy).not.toHaveBeenCalled();
    const saved = JSON.parse(images(id)[0].prompt); expect(saved).toEqual({ schema: 'guoyi-ai-image-v1', source: 'chatgpt_manual', prompt: '手工提示', uploaded_by: '1:admin' });
    expect((await (await api(id, undefined, 'GET')).json()).images[0]).toMatchObject({ source: 'chatgpt_manual', prompt: '手工提示', uploaded_by: '1:admin' });
  });

  it('旧url/key复用历史记录，image_id仅选择当前素材已有图片，换封面清空审核并取消排期/任务', async () => {
    const id = fixture({ status: 'scheduled', reviewed_version: 1, reviewed_by: 'human', scheduled_at: '2030-01-01T00:00:00Z' });
    const upload = await uploaded();
    const imageId = Number(db.sqlite.prepare('INSERT INTO ai_images(content_id,url,r2_key,prompt) VALUES(?,?,?,?)').run(id, upload.url, upload.key, '旧提示').lastInsertRowid);
    db.sqlite.prepare("INSERT INTO ai_schedules(content_id,version,status,scheduled_at) VALUES(?,1,'running','2030-01-01T00:00:00Z')").run(id);
    db.sqlite.prepare("INSERT INTO ai_tasks(content_id,type,status,version,input_snapshot) VALUES(?,'image','running',1,'{}')").run(id);
    let response = await api(id, { action: 'attach_image', version: 1, ...upload }); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ image_id: imageId, version: 2, status: 'draft' });
    expect(images(id)).toHaveLength(1); expect(row(id)).toMatchObject({ image: upload.url, reviewed_version: null, reviewed_by: null, reviewed_at: null, scheduled_at: null });
    expect(db.sqlite.prepare('SELECT status FROM ai_schedules WHERE content_id=?').get(id)?.status).toBe('cancelled'); expect(tasks(id)[0].status).toBe('cancelled');
    response = await api(id, { action: 'attach_image', version: 2, image_id: imageId }); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ image_id: imageId, version: 2, status: 'draft' }); expect(images(id)).toHaveLength(1);
    const other = fixture(); expect((await api(other, { action: 'attach_image', version: 1, image_id: imageId })).status).toBe(400);
    const detail = await (await api(id, undefined, 'GET')).json(); expect(detail.images[0]).toMatchObject({ prompt: '旧提示', source: 'legacy' });
  });

  it('旧url不带key从规范URL推导并验证，新手工上传保存manual_upload来源', async () => {
    const id = fixture(), upload = await uploaded();
    expect((await api(id, { action: 'attach_image', version: 1, url: upload.url, source: 'manual_upload', prompt: '' })).status).toBe(200);
    expect(images(id)[0].r2_key).toBe(upload.key); expect(JSON.parse(images(id)[0].prompt).source).toBe('manual_upload');
  });

  it.each([
    ['外部URL', { url: 'https://evil.example.com/cms/manual.png', key: 'cms/manual.png' }],
    ['私有源文件', { url: 'https://media.example.com/ai-content/sources/secret.enc', key: 'ai-content/sources/secret.enc' }],
    ['key不匹配', { url: 'https://media.example.com/cms/manual.png', key: 'cms/different.png' }],
    ['明文路径遍历', { url: 'https://media.example.com/cms/../cms/manual.png', key: 'cms/../cms/manual.png' }],
    ['编码路径遍历', { url: 'https://media.example.com/cms/%2e%2e/cms/manual.png', key: 'cms/%2e%2e/cms/manual.png' }],
    ['编码分隔符', { url: 'https://media.example.com/cms/%2fmanual.png', key: 'cms/%2fmanual.png' }],
    ['查询参数', { url: 'https://media.example.com/cms/manual.png?x=1', key: 'cms/manual.png?x=1' }],
  ])('拒绝%s且不调用外部URL', async (_label, upload) => {
    const id = fixture(); await uploaded(); const spy = mockImage();
    expect((await api(id, { action: 'attach_image', version: 1, ...upload })).status).toBe(400);
    expect(images(id)).toHaveLength(0); expect(row(id).version).toBe(1); expect(spy).not.toHaveBeenCalled();
  });

  it.each([['伪PNG', new TextEncoder().encode('<script>not an image</script>')], ['GIF', new TextEncoder().encode('GIF89a synthetic')], ['空文件', new Uint8Array()], ['超5MB', new Uint8Array(5 * 1024 * 1024 + 1)]])('拒绝%s真实内容', async (_label, bytes) => {
    const id = fixture(), upload = await uploaded('cms/manual.png', bytes);
    expect((await api(id, { action: 'attach_image', version: 1, ...upload })).status).toBe(400); expect(images(id)).toHaveLength(0);
  });

  it.each(['jpeg', 'webp'])('接受%s真实magic，不依赖扩展名和MIME声明', async format => {
    const bytes = new Uint8Array(24);
    if (format === 'jpeg') { bytes.set([255, 216, 255]); bytes.set([255, 217], bytes.length - 2); }
    else { bytes.set(new TextEncoder().encode('RIFF')); bytes.set(new TextEncoder().encode('WEBPVP8 '), 8); }
    const id = fixture(), upload = await uploaded(`cms/${format}.bin`, bytes);
    expect((await api(id, { action: 'attach_image', version: 1, ...upload, source: 'manual_upload', prompt: 'magic验证', library_only: true })).status).toBe(200);
    expect(images(id)).toHaveLength(1);
  });

  it('已关联图片仍复验存在性及magic；不存在对象不可以历史image_id绕过', async () => {
    const id = fixture(), upload = await uploaded();
    const first = await (await api(id, { action: 'attach_image', version: 1, ...upload, library_only: true })).json();
    r2.objects.delete(upload.key); expect((await api(id, { action: 'attach_image', version: 1, image_id: first.image_id })).status).toBe(400);
    await r2.put(upload.key, new TextEncoder().encode('fake')); expect((await api(id, { action: 'attach_image', version: 1, image_id: first.image_id })).status).toBe(400);
  });

  it('PUT拒绝未经当前素材图片库验证的新封面，允许不变旧封面/清空/当前已验证图片', async () => {
    const id = fixture({ image: 'https://legacy.example.com/old.png' }), upload = await uploaded();
    expect((await api(id, { version: 1, image: upload.url }, 'PUT')).status).toBe(400);
    expect((await api(id, { version: 1, image: row(id).image, title_zh: '保留旧封面' }, 'PUT')).status).toBe(200);
    expect((await api(id, { version: 2, image: '' }, 'PUT')).status).toBe(200);
    expect((await api(id, { action: 'attach_image', version: 3, ...upload, library_only: true })).status).toBe(200);
    expect((await api(id, { version: 3, image: upload.url }, 'PUT')).status).toBe(200); expect(row(id).version).toBe(4);
    const other = fixture(); expect((await api(other, { version: 1, image: upload.url }, 'PUT')).status).toBe(400);
  });

  it.each(['published', 'archived'])('%s拒绝入库与封面变更', async status => {
    const id = fixture({ status }), upload = await uploaded();
    for (const library_only of [true, false]) expect((await api(id, { action: 'attach_image', version: 1, ...upload, library_only })).status).toBe(409);
    expect(images(id)).toHaveLength(0);
  });

  it('入库批处理前版本冲突不能把图片挂到新版', async () => {
    const id = fixture(), upload = await uploaded();
    const original = db.batch.bind(db);
    vi.spyOn(db, 'batch').mockImplementationOnce(async statements => { db.sqlite.prepare("UPDATE ai_contents SET version=2,title_zh='并发修改' WHERE id=?").run(id); return original(statements); });
    expect((await api(id, { action: 'attach_image', version: 1, ...upload, library_only: true })).status).toBe(409);
    expect(images(id)).toHaveLength(0); expect(row(id).title_zh).toBe('并发修改');
  });
});

describe('后台API生成的持久幂等和过期输出清理', () => {
  it('成功生图保存api/model/uploaded_by并直接选封面，同完成键旧版本重放不再fetch', async () => {
    configure(); const spy = mockImage(), id = fixture(); const body = { action: 'image', version: 1, prompt: '合成示意图', idempotency_key: 'same_image_key' };
    const first = await api(id, body); expect(first.status).toBe(200); const result = await first.json();
    expect(result).toMatchObject({ version: 2, status: 'draft', task_id: expect.any(Number) });
    const replay = await api(id, body); expect(replay.status).toBe(200); expect(await replay.json()).toMatchObject({ task_id: result.task_id, version: 2, status: 'draft', replayed: true, url: result.url });
    expect(spy).toHaveBeenCalledTimes(1); expect(tasks(id)).toHaveLength(1); expect(images(id)).toHaveLength(1); expect(row(id).image).toBe(result.url);
    expect(JSON.parse(images(id)[0].prompt)).toMatchObject({ schema: 'guoyi-ai-image-v1', source: 'api', prompt: '合成示意图', model: 'synthetic-image-model', uploaded_by: '1:admin' });
    const detail = await (await api(id, undefined, 'GET')).json(); expect(detail.images[0]).toMatchObject({ source: 'api', prompt: '合成示意图', model: 'synthetic-image-model', uploaded_by: '1:admin' });
    expect(JSON.stringify(tasks(id))).not.toContain(env.AI_IMAGE_API_KEY);
  });

  it.each(['missing_binding', 'missing_url', 'http_url', 'credential_url'])('存储配置%s无效时先返回503，不请求收费图片服务', async kind => {
    configure(); const spy = mockImage(), id = fixture();
    if (kind === 'missing_binding') env.R2 = undefined as unknown as R2Bucket;
    if (kind === 'missing_url') env.R2_PUBLIC_URL = '';
    if (kind === 'http_url') env.R2_PUBLIC_URL = 'http://media.example.com';
    if (kind === 'credential_url') env.R2_PUBLIC_URL = 'https://media.example.com?key=synthetic-misconfigured-secret';
    const response = await api(id, { action: 'image', version: 1, prompt: '存储预检图', idempotency_key: 'storage_guard_key' });
    expect(response.status).toBe(503); expect(await response.text()).not.toContain('synthetic-misconfigured-secret');
    expect(spy).not.toHaveBeenCalled(); expect(images(id)).toHaveLength(0); expect(r2.objects.size).toBe(0);
    expect(tasks(id)[0].status).toBe('failed');
  });

  it('同键不同prompt、version、content或图片config拒绝且不再付费', async () => {
    configure(); const spy = mockImage(), id = fixture(); const body = { action: 'image', version: 1, prompt: '原提示', idempotency_key: 'collision_key' };
    expect((await api(id, body)).status).toBe(200);
    expect((await api(id, { ...body, prompt: '不同提示' })).status).toBe(409);
    expect((await api(id, { ...body, version: 2 })).status).toBe(409);
    expect((await api(fixture(), body)).status).toBe(409);
    env.AI_IMAGE_MODEL = 'different-model'; expect((await api(id, body)).status).toBe(409);
    expect(spy).toHaveBeenCalledTimes(1); expect(tasks(id)).toHaveLength(1);
  });

  it.each([
    { image_adapter: 'openai' }, { image_size: '1536x1024' }, { image_quality: 'high' }, { image_format: 'webp' },
  ])('同键图片配置%j变化按不同输入拒绝', async config => {
    configure(); const spy = mockImage(), id = fixture(), body = { action: 'image', version: 1, prompt: '配置指纹', idempotency_key: 'config_image_key' };
    expect((await api(id, body)).status).toBe(200);
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify(config));
    expect((await api(id, body)).status).toBe(409); expect(spy).toHaveBeenCalledTimes(1);
  });

  it('同键并发只一次fetch并返回在途task，不同键在processing也不调用', async () => {
    configure(); let release!: (response: Response) => void;
    const waiting = new Promise<Response>(resolve => { release = resolve; });
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => waiting), id = fixture();
    const body = { action: 'image', version: 1, prompt: '并发图片', idempotency_key: 'concurrent_image_key' };
    const first = api(id, body); await waitForFetch(spy);
    const second = await api(id, body); expect(second.status).toBe(200); expect(await second.json()).toMatchObject({ status: 'processing', task_status: 'running', task_id: tasks(id)[0].id, replayed: true });
    expect((await api(id, { ...body, idempotency_key: 'other_image_key' })).status).toBe(409);
    release(imageResponse()); expect((await first).status).toBe(200); expect(spy).toHaveBeenCalledTimes(1); expect(tasks(id)).toHaveLength(1);
  });

  it('真正同时抵达的同键请求只有一个claim/provider调用', async () => {
    configure(); const spy = mockImage(), id = fixture(), body = { action: 'image', version: 1, prompt: '同一输入', idempotency_key: 'simultaneous_key' };
    const results = await Promise.all([api(id, body), api(id, body)]);
    expect(results.every(result => result.status === 200)).toBe(true); expect(spy).toHaveBeenCalledTimes(1); expect(tasks(id)).toHaveLength(1);
  });

  it('不同键和无键同时请求同版本仍只有一次fetch，CAS败者不创建付费任务', async () => {
    configure(); const spy = mockImage(), id = fixture();
    const results = await Promise.all([
      api(id, { action: 'image', version: 1, prompt: '并发A', idempotency_key: 'different_key_a' }),
      api(id, { action: 'image', version: 1, prompt: '并发B', idempotency_key: 'different_key_b' }),
      api(id, { action: 'image', version: 1, prompt: '并发C' }),
    ]);
    expect(results.filter(response => response.status === 200)).toHaveLength(1); expect(spy).toHaveBeenCalledTimes(1); expect(tasks(id)).toHaveLength(1);
  });

  it('失败同键不重发，generic retry image拒绝自动重复计费，明确新图片新键可提交', async () => {
    configure(); const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('unknown provider result')).mockImplementation(async () => imageResponse());
    const id = fixture(), body = { action: 'image', version: 1, prompt: '失败原提示', idempotency_key: 'failed_image_key' };
    expect((await api(id, body)).status).toBe(502); expect(tasks(id)[0].status).toBe('failed');
    expect(JSON.parse(tasks(id)[0].input_snapshot).prompt).toBe('失败原提示');
    expect((await api(id, body)).status).toBe(409); const retry = await api(id, { action: 'retry', version: 1 });
    expect(retry.status).toBe(409); expect(await retry.text()).toContain('不可自动重试'); expect(spy).toHaveBeenCalledTimes(1);
    expect((await api(id, { ...body, idempotency_key: 'explicit_new_key' })).status).toBe(200); expect(spy).toHaveBeenCalledTimes(2);
  });

  it('已存在结果未知running同键永不重发', async () => {
    configure(); const spy = mockImage(), id = fixture(), body = { action: 'image', version: 1, prompt: '未知输出', idempotency_key: 'unknown_image_key' };
    const first = await api(id, body); expect(first.status).toBe(200);
    db.sqlite.prepare("UPDATE ai_tasks SET status='running' WHERE content_id=?").run(id);
    const replay = await api(id, body); expect(replay.status).toBe(200); expect(await replay.json()).toMatchObject({ task_status: 'running' }); expect(spy).toHaveBeenCalledTimes(1);
  });

  it('R2写入后D1失败清理新对象、不删除既有关联图片', async () => {
    configure(); mockImage(); const id = fixture(), old = await uploaded('cms/old.png');
    db.sqlite.prepare('INSERT INTO ai_images(content_id,url,r2_key,prompt) VALUES(?,?,?,?)').run(id, old.url, old.key, '旧图');
    const original = r2.put.bind(r2);
    vi.spyOn(r2, 'put').mockImplementation(async (key, bytes) => { const result = await original(key, bytes); db.failNextBatch = true; return result; });
    expect((await api(id, { action: 'image', version: 1, prompt: 'D1失败图', idempotency_key: 'r2_d1_failure_key' })).status).toBe(500);
    expect([...r2.objects.keys()]).toEqual([old.key]); expect(images(id)).toHaveLength(1); expect(tasks(id)[0].status).toBe('failed'); expect(row(id).image).toBe('');
  });

  it('D1结果提交成功但确认丢失时，清理检查不删除已经关联的新生成对象', async () => {
    configure(); mockImage(); const id = fixture(), original = db.batch.bind(db); let batches = 0;
    vi.spyOn(db, 'batch').mockImplementation(async statements => {
      const result = await original(statements); batches++;
      if (batches === 2) throw new Error('synthetic acknowledgement lost after commit');
      return result;
    });
    const body = { action: 'image', version: 1, prompt: '确认丢失', idempotency_key: 'lost_ack_image_key' };
    expect((await api(id, body)).status).toBe(500);
    expect(images(id)).toHaveLength(1); expect(r2.objects.has(images(id)[0].r2_key)).toBe(true); expect(row(id).image).toBe(images(id)[0].url);
    expect((await api(id, body)).status).toBe(409);
  });

  it('晚到生图不会覆盖新版手工封面，清理旧输出且保留新版对象', async () => {
    configure(); let release!: (response: Response) => void;
    const waiting = new Promise<Response>(resolve => { release = resolve; }), spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => waiting);
    const id = fixture(), running = api(id, { action: 'image', version: 1, prompt: '晚到图', idempotency_key: 'late_output_key' }); await waitForFetch(spy);
    const manual = await uploaded('cms/new-manual.png'); expect((await api(id, { action: 'attach_image', version: 1, ...manual, source: 'chatgpt_manual', prompt: '新版图片' })).status).toBe(200);
    release(imageResponse()); expect((await running).status).toBe(409);
    expect(row(id)).toMatchObject({ image: manual.url, version: 2, status: 'draft' }); expect([...r2.objects.keys()]).toEqual([manual.key]); expect(images(id)).toHaveLength(1); expect(tasks(id)[0].status).toBe('cancelled');
  });

  it('provider失败快照脱敏已知服务密钥', async () => {
    configure(); vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(`synthetic failure ${env.AI_IMAGE_API_KEY} ${env.ADMIN_JWT_SECRET}`, { status: 500 }));
    const id = fixture(); expect((await api(id, { action: 'image', version: 1, prompt: '失败证据', idempotency_key: 'redaction_image_key' })).status).toBe(502);
    expect(tasks(id)[0].output_snapshot).toContain('[redacted]'); expect(JSON.stringify(tasks(id))).not.toContain(env.AI_IMAGE_API_KEY); expect(JSON.stringify(tasks(id))).not.toContain(env.ADMIN_JWT_SECRET);
  });

  it('无幂等键旧生图调用继续兼容，无图片密钥失败不fetch', async () => {
    const spy = mockImage(), id = fixture();
    expect((await api(id, { action: 'image', version: 1, prompt: '无密钥' })).status).toBe(503); expect(spy).not.toHaveBeenCalled(); expect(tasks(id)[0].status).toBe('failed');
    configure(); expect((await api(id, { action: 'image', version: 1, prompt: '旧调用' })).status).toBe(200); expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(['short', 'bad/key/123', '', 123])('拒绝不规范幂等键 %s', async idempotency_key => {
    configure(); const spy = mockImage(), id = fixture();
    expect((await api(id, { action: 'image', version: 1, prompt: '测试', idempotency_key })).status).toBe(400); expect(spy).not.toHaveBeenCalled(); expect(tasks(id)).toHaveLength(0);
  });
});

describe('火山Seedream图片转存与持久任务集成', () => {
  const config = { image_adapter: 'volcengine', image_base_url: 'https://ark.cn-beijing.volces.com/api/v3', image_model: 'doubao-seedream-5-5-261028', image_size: '2K', image_format: 'jpeg', image_background: 'opaque', image_watermark: true };
  function configureVolcengine(overrides: Record<string, unknown> = {}) {
    env.AI_IMAGE_API_KEY = 'synthetic-volcengine-secret';
    db.sqlite.prepare('UPDATE ai_config SET config_json=? WHERE id=1').run(JSON.stringify({ ...config, ...overrides }));
  }
  function mockVolcengine() {
    const signedURL = 'https://synthetic.tos-cn-beijing.volces.com/generated.png?signature=synthetic-expiring-signature';
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === `${config.image_base_url}/images/generations`) {
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({ model: config.image_model, size: '2K', response_format: 'url', stream: false });
        expect(body).not.toHaveProperty('n'); expect(body).not.toHaveProperty('image'); expect(body).not.toHaveProperty('layer_decomposition');
        return Response.json({ data: [{ url: signedURL }], usage: { generated_images: 1 } });
      }
      expect(String(input)).toBe(signedURL);
      expect(new Headers(init?.headers).has('Authorization')).toBe(false);
      return new Response(png, { headers: { 'Content-Type': 'image/png' } });
    });
  }

  it('官方临时URL只用于下载，R2封面和图库持久保存，同完成键重放不再调用', async () => {
    configureVolcengine(); const spy = mockVolcengine(), id = fixture();
    const body = { action: 'image', version: 1, prompt: '横向弹簧结构概念图', idempotency_key: 'volcengine_r2_key' };
    const response = await api(id, body); expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.url).toMatch(/^https:\/\/media\.example\.com\/cms\/ai-content\//);
    expect(result.key).toMatch(/\.png$/); // Requested JPEG does not override actual PNG bytes.
    expect(r2.objects.has(result.key)).toBe(true); expect(images(id)).toHaveLength(1);
    expect(row(id)).toMatchObject({ image: result.url, status: 'draft', version: 2, reviewed_version: null, scheduled_at: null });
    expect(JSON.parse(images(id)[0].prompt)).toMatchObject({ source: 'api', model: config.image_model });
    expect(JSON.parse(tasks(id)[0].output_snapshot)).toMatchObject({ adapter: 'volcengine', parameters: { background: 'opaque', watermark: true }, usage: { generated_images: 1 } });
    expect(JSON.stringify(tasks(id))).not.toContain('synthetic-expiring-signature');
    expect(JSON.stringify(tasks(id))).not.toContain(env.AI_IMAGE_API_KEY);
    expect((await api(id, body)).status).toBe(200); expect(spy).toHaveBeenCalledTimes(2);
    expect(tasks(id)).toHaveLength(1); expect(images(id)).toHaveLength(1);
  });

  it.each([{ image_background: 'auto' }, { image_watermark: false }])('同键火山配置%j变化不得重放或再次调用', async override => {
    configureVolcengine(); const spy = mockVolcengine(), id = fixture();
    const body = { action: 'image', version: 1, prompt: '火山配置指纹', idempotency_key: 'volcengine_flags_key' };
    expect((await api(id, body)).status).toBe(200);
    configureVolcengine(override);
    expect((await api(id, body)).status).toBe(409); expect(spy).toHaveBeenCalledTimes(2);
    expect(tasks(id)).toHaveLength(1);
  });

  it('HTTP200业务错误保存失败任务而不创建R2对象，同键不重试', async () => {
    configureVolcengine(); const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: { code: 'ModelNotOpen', message: `synthetic ${env.AI_IMAGE_API_KEY}` } }));
    const id = fixture(), body = { action: 'image', version: 1, prompt: '火山业务错误', idempotency_key: 'volcengine_failed_key' };
    const first = await api(id, body); expect(first.status).toBe(502); expect(await first.text()).toContain('开通');
    expect(tasks(id)[0].status).toBe('failed'); expect(row(id).status).toBe('failed'); expect(r2.objects.size).toBe(0); expect(images(id)).toHaveLength(0);
    expect(JSON.stringify(tasks(id))).not.toContain(env.AI_IMAGE_API_KEY);
    expect((await api(id, body)).status).toBe(409); expect(spy).toHaveBeenCalledTimes(1);
  });

  it('火山地址配置错误时不发送密钥，也不生成图片', async () => {
    configureVolcengine({ image_base_url: 'https://untrusted.example.com/api/v3' });
    const spy = mockImage(), id = fixture();
    expect((await api(id, { action: 'image', version: 1, prompt: '错误地址', idempotency_key: 'volcengine_base_key' })).status).toBe(503);
    expect(spy).not.toHaveBeenCalled(); expect(images(id)).toHaveLength(0);
  });
});
