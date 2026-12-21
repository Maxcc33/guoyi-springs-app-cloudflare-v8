import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { SQLiteD1, fakeR2 } from './helpers/sqlite-d1';
import { createToken } from '../functions/_shared/auth';
import * as news from '../functions/api/cms/news';
import * as detail from '../functions/api/cms/news/[id]';
import * as products from '../functions/api/cms/products';
import * as productDetail from '../functions/api/cms/products/[id]';
import * as messages from '../functions/api/messages';
import * as upload from '../functions/api/admin/upload';

vi.mock('resend', () => ({ Resend: class { emails = { send: vi.fn(async () => ({ data: { id: 'test-email' }, error: null })) }; } }));

let db: SQLiteD1;
let env: Record<string, unknown>;
let token: string;
const ctx = (request: Request, params: Record<string, string> = {}) => ({ request, env, params, waitUntil() {}, next() {} } as never);
const req = (path: string, body?: unknown, authenticated = false, method?: string) => new Request(`https://guoyisprings.com${path}`, {
  method: method || (body ? 'POST' : 'GET'),
  headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: `Bearer ${token}` } : {}), Origin: 'https://guoyisprings.cn' },
  body: body ? JSON.stringify(body) : undefined,
});

beforeEach(async () => {
  db = new SQLiteD1(); db.migrate();
  db.sqlite.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, name TEXT, phone TEXT, email TEXT, message TEXT, created_at TEXT)');
  const kv = new Map<string, string>();
  env = { DB: db.asD1(), R2: fakeR2(), ADMIN_JWT_SECRET: 'unit-test-secret-not-a-production-credential', R2_PUBLIC_URL: 'https://media.example.com',
    'form-submit-limit': { get: async (key: string) => kv.get(key), put: async (key: string, value: string) => kv.set(key, value) }, RESEND_API_KEY: 'test-only' };
  token = await createToken({ id: 1, username: 'admin' }, String(env.ADMIN_JWT_SECRET));
});
afterEach(() => { db.close(); vi.restoreAllMocks(); });

describe('Existing CMS regression', () => {
  it('keeps published news public and defaults new manual articles to drafts', async () => {
    const before = await news.onRequestGet(ctx(req('/api/cms/news?limit=100')));
    const initial = await before.json(); expect(initial.list.length).toBe(3);
    const created = await news.onRequestPost(ctx(req('/api/cms/news', { title_zh: '中文手动草稿', category_zh: '技术文章' }, true)));
    expect(created.status).toBe(201);
    const result = await created.json();
    expect(db.sqlite.prepare('SELECT published FROM news WHERE id=?').get(result.id)?.published).toBe(0);
    const hidden = await detail.onRequestGet(ctx(req('/api/cms/news/' + result.id), { id: String(result.id) }));
    expect(hidden.status).toBe(404);
    const update = await detail.onRequestPut(ctx(req('/api/cms/news/' + result.id, { published: 1 }, true, 'PUT'), { id: String(result.id) }));
    expect(update.status).toBe(200);
    const visible = await detail.onRequestGet(ctx(req('/api/cms/news/' + result.id), { id: String(result.id) })); expect(visible.status).toBe(200);
  });
  it('keeps the three categories enforced on server', async () => {
    const response = await news.onRequestPost(ctx(req('/api/cms/news', { title_zh: '文章', category_zh: '任意分类' }, true)));
    expect(response.status).toBe(400);
  });
  it('blocks unauthenticated writes and clamps malformed pagination', async () => {
    expect((await news.onRequestPost(ctx(req('/api/cms/news', { title_zh: '未授权' })))).status).toBe(401);
    const response = await news.onRequestGet(ctx(req('/api/cms/news?page=-100&limit=9999999'))); const data = await response.json();
    expect(data.page).toBe(1); expect(data.limit).toBe(100);
  });
  it('retains products read API and does not alter their rows', async () => {
    const response = await products.onRequestGet(ctx(req('/api/cms/products')));
    expect(response.status).toBe(200); expect((await response.json()).list.length).toBe(5);
  });
  it('preserves authenticated product management with new auth while leaving original products intact', async () => {
    const before = db.sqlite.prepare('SELECT id,name_zh FROM products ORDER BY id').all();
    const body = { name_zh: '仅本地软件测试产品', published: 0, specs_zh: ['仅测试规格'] };
    expect((await products.onRequestPost(ctx(req('/api/cms/products', body)))).status).toBe(401);
    const created = await products.onRequestPost(ctx(req('/api/cms/products', body, true)));
    expect(created.status).toBe(201); const { id } = await created.json(); const params = { id: String(id) };
    expect((await productDetail.onRequestGet(ctx(req('/api/cms/products/' + id), params))).status).toBe(404);
    expect((await productDetail.onRequestPut(ctx(req('/api/cms/products/' + id, { name_zh: '本地测试修改', published: 1 }, true, 'PUT'), params))).status).toBe(200);
    const visible = await productDetail.onRequestGet(ctx(req('/api/cms/products/' + id), params));
    expect(visible.status).toBe(200); expect((await visible.json()).name_zh).toBe('本地测试修改');
    expect((await productDetail.onRequestDelete(ctx(req('/api/cms/products/' + id, undefined, true, 'DELETE'), params))).status).toBe(200);
    expect(db.sqlite.prepare('SELECT id,name_zh FROM products ORDER BY id').all()).toEqual(before);
  });
  it('allows the cn domain CORS to read the same Cloudflare news handler', async () => {
    const response = await news.onRequestGet(ctx(req('/api/cms/news')));
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://guoyisprings.cn');
    expect(response.headers.get('Vary')).toContain('Origin');
  });
});

describe('Existing contact and image APIs', () => {
  it('stores inquiries in the same DB and keeps existing duplicate limit', async () => {
    const body = { name: '测试客户', phone: '13800000000', email: 'test@example.com', message: '询价测试，请忽略' };
    const response = await messages.onRequestPost(ctx(req('/api/messages', body)));
    expect(response.status).toBe(200);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM messages').get()?.count).toBe(1);
    const second = await messages.onRequestPost(ctx(req('/api/messages', body))); expect(second.status).toBe(429);
  });
  it('requires admin on image uploads and reports missing R2 config', async () => {
    const form = new FormData(); form.append('file', new File([new Uint8Array([137,80,78,71])], 'test.png', { type: 'image/png' }));
    expect((await upload.onRequestPost(ctx(new Request('https://guoyisprings.com/api/admin/upload', { method: 'POST', body: form })))).status).toBe(401);
    delete env.R2_PUBLIC_URL;
    const request = new Request('https://guoyisprings.com/api/admin/upload', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
    expect((await upload.onRequestPost(ctx(request))).status).toBe(503);
  });
  it('uploads a manually selected image to existing R2 and returns a stable public path', async () => {
    const form = new FormData(); form.append('file', new File([new Uint8Array([137,80,78,71])], 'unsafe.php', { type: 'image/png' }));
    const response = await upload.onRequestPost(ctx(new Request('https://guoyisprings.com/api/admin/upload', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form })));
    expect(response.status).toBe(200); const body = await response.json(); expect(body.url).toMatch(/^https:\/\/media\.example\.com\/cms\/.*\.png$/);
    expect((env.R2 as ReturnType<typeof fakeR2>).objects.size).toBe(1);
  });
});
