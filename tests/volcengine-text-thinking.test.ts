import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SQLiteD1 } from './helpers/sqlite-d1';
import {
  generateText, generateTranslation, readConfig, VOLCENGINE_IMAGE_BASE_URL,
} from '../functions/_shared/ai-content-ai';
import type { AIContentEnv, ContentRow } from '../functions/_shared/ai-content';

const chinese = {
  title_zh: '合成弹簧测试文章', summary_zh: '合成材料说明。',
  content_zh: '合成正文 SUS304，2 mm。\n\n参考 https://example.com/materials。',
};
const english = {
  title_en: 'Synthetic spring test article', summary_en: 'Synthetic material guidance.',
  content_en: 'Synthetic body: SUS304, 2 mm.\n\nSee https://example.com/materials.',
};
const organized = { ...chinese, ...english, category_zh: '技术文章' };
const content = { ...organized, status: 'draft', version: 1 } as ContentRow;
let db: SQLiteD1, env: AIContentEnv;

function response(value: unknown) {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }));
}
function mockAI(value: unknown = organized) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response(value));
}
function configure(base = VOLCENGINE_IMAGE_BASE_URL, model = 'doubao-seed-2-2-turbo-261215') {
  env.AI_TEXT_API_KEY = 'synthetic-text-thinking-test-key';
  env.AI_TEXT_BASE_URL = base;
  env.AI_TEXT_MODEL = model;
}
async function invoke(action: 'organize' | 'translate') {
  const config = await readConfig(env);
  return action === 'organize'
    ? generateText(env, config, { source: { raw_text: chinese.content_zh }, content, facts: [] })
    : generateTranslation(env, config, chinese);
}

beforeEach(() => {
  db = new SQLiteD1(); db.migrate();
  env = { DB: db.asD1(), ADMIN_JWT_SECRET: 'synthetic-text-thinking-jwt' } as AIContentEnv;
});
afterEach(() => { db.close(); vi.restoreAllMocks(); });

describe.each(['organize', 'translate'] as const)('Volcengine %s request thinking', action => {
  it.each([
    ['model ID', VOLCENGINE_IMAGE_BASE_URL, 'doubao-seed-2-2-turbo-261215'],
    ['endpoint ID', VOLCENGINE_IMAGE_BASE_URL, 'ep-synthetic-text-endpoint'],
    ['normalized root', 'https://ARK.CN-BEIJING.VOLCES.COM:443/api/v3/', 'doubao-seed-2-2-turbo-261215'],
  ])('disables thinking for %s and preserves JSON, messages and authentication', async (_label, base, model) => {
    configure(base, model); const spy = mockAI();
    const result = await invoke(action);
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0];
    const request = JSON.parse(init!.body as string);
    expect(url).toBe(`${VOLCENGINE_IMAGE_BASE_URL}/chat/completions`);
    expect(request).toMatchObject({ model, thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
    expect(request.messages[0].role).toBe('system');
    expect(request.messages[0].content).toContain('JSON');
    expect(request.messages[1].role).toBe('user');
    expect(JSON.stringify(request)).not.toContain(env.AI_TEXT_API_KEY);
    expect(init!.headers).toMatchObject({ Authorization: `Bearer ${env.AI_TEXT_API_KEY}`, 'Content-Type': 'application/json' });
    expect(init!.redirect).toBe('manual');
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(result.fields).toMatchObject(english);
    expect(result.model).toBe(model);
    if (action === 'translate') {
      expect(JSON.parse(request.messages[1].content)).toEqual(chinese);
      expect(result.fields).toEqual(english);
    } else {
      expect(JSON.parse(request.messages[1].content)).toEqual({ source: { raw_text: chinese.content_zh }, content, facts: [] });
      expect(result.fields).toMatchObject(chinese);
    }
  });

  it.each([
    'https://api.openai.com/v1',
    'https://ai.example.com/v1',
    'https://ark.cn-beijing.volces.com.evil.example/api/v3',
    'https://ark.cn-beijing.volces.com/api/v4',
  ])('does not add Ark-only options for %s even with the same model name', async base => {
    configure(base); const spy = mockAI();
    await invoke(action);
    expect(spy).toHaveBeenCalledTimes(1);
    const request = JSON.parse(spy.mock.calls[0][1]!.body as string);
    expect(request).not.toHaveProperty('thinking');
    expect(request).not.toHaveProperty('reasoning_effort');
    expect(request.response_format).toEqual({ type: 'json_object' });
    expect(request.model).toBe('doubao-seed-2-2-turbo-261215');
  });

  it('does not change the existing 503 behavior or make a request when the text key is missing', async () => {
    configure(); delete env.AI_TEXT_API_KEY; const spy = mockAI();
    await expect(invoke(action)).rejects.toMatchObject({ status: 503 });
    expect(spy).not.toHaveBeenCalled();
  });

  it('preserves provider failure handling without retrying or switching providers', async () => {
    configure();
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('synthetic upstream failure', { status: 500 }));
    await expect(invoke(action)).rejects.toMatchObject({ status: 502 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(spy.mock.calls[0][1]!.body as string).thinking).toEqual({ type: 'disabled' });
  });
});

describe('Volcengine organized article English fallback', () => {
  it('disables thinking on both the organization and missing-English translation requests', async () => {
    configure(VOLCENGINE_IMAGE_BASE_URL, 'ep-synthetic-text-endpoint');
    const spy = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected fetch in synthetic text test'))
      .mockImplementationOnce(async () => response({ ...chinese, category_zh: '技术文章' }))
      .mockImplementationOnce(async () => response(english));
    const result = await invoke('organize');
    expect(spy).toHaveBeenCalledTimes(2);
    for (const [url, init] of spy.mock.calls) {
      expect(url).toBe(`${VOLCENGINE_IMAGE_BASE_URL}/chat/completions`);
      expect(JSON.parse(init!.body as string)).toMatchObject({
        model: 'ep-synthetic-text-endpoint', thinking: { type: 'disabled' }, response_format: { type: 'json_object' },
      });
    }
    expect(JSON.parse(JSON.parse(spy.mock.calls[1][1]!.body as string).messages[1].content)).toEqual(chinese);
    expect(result.fields).toMatchObject({ ...chinese, ...english });
  });

  it.each(['https://api.openai.com/v1', 'https://ai.example.com/v1'])('keeps both fallback requests unchanged for %s', async base => {
    configure(base);
    const spy = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected fetch in synthetic text test'))
      .mockImplementationOnce(async () => response({ ...chinese, category_zh: '技术文章' }))
      .mockImplementationOnce(async () => response(english));
    const result = await invoke('organize');
    expect(spy).toHaveBeenCalledTimes(2);
    for (const [url, init] of spy.mock.calls) {
      expect(url).toBe(`${base}/chat/completions`);
      const request = JSON.parse(init!.body as string);
      expect(request).not.toHaveProperty('thinking');
      expect(request).not.toHaveProperty('reasoning_effort');
      expect(request.response_format).toEqual({ type: 'json_object' });
    }
    expect(result.fields).toMatchObject({ ...chinese, ...english });
  });
});
