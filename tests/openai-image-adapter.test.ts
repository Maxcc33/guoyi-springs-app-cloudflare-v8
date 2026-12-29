import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateImage, readConfig, validateConfig, ServiceConfig, DEFAULT_SCHEDULE } from '../functions/_shared/ai-content-ai';
import { ContentError } from '../functions/_shared/ai-content';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const base: ServiceConfig = { text_model: '', text_base_url: '', image_model: 'synthetic-image-model', image_base_url: 'https://api.openai.com/v1', schedule: DEFAULT_SCHEDULE };
const env: any = { AI_IMAGE_API_KEY: 'synthetic-openai-image-secret' };
afterEach(() => vi.restoreAllMocks());

describe('OpenAI image adapter and offline safety', () => {
  it('uses explicit OpenAI image parameters without unsupported response_format', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: png }], usage: { input_tokens: 12, output_tokens: 20, total_tokens: 32, nested: { unsafe: 'no' } } }));
    const result = await generateImage(env, { ...base, image_adapter: 'openai', image_size: '1536x1024', image_quality: 'medium', image_format: 'jpeg' }, '合成弹簧概念配图');
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    const payload = JSON.parse(String(init?.body));
    expect(payload).toMatchObject({ model: base.image_model, n: 1, size: '1536x1024', quality: 'medium', output_format: 'jpeg', output_compression: 85 });
    expect(payload).not.toHaveProperty('response_format');
    expect(payload.prompt).toContain('不要虚构真实厂房');
    expect(payload.prompt).toContain('概念示意图');
    expect((init?.headers as any).Authorization).toBe(`Bearer ${env.AI_IMAGE_API_KEY}`);
    expect(result.mime).toBe('image/png'); // Trust actual bytes, not requested extension.
    expect(result.bytes).toEqual(new Uint8Array(Buffer.from(png, 'base64')));
    expect(result.output).toMatchObject({ adapter: 'openai', usage: { input_tokens: 12, output_tokens: 20, total_tokens: 32 } });
    expect((result.output as any).usage).not.toHaveProperty('nested');
  });

  it('preserves the old compatible payload even when new UI settings are present', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: png }] }));
    await generateImage(env, { ...base, image_adapter: 'compatible', image_size: '1536x1024', image_quality: 'medium', image_format: 'webp' }, '合成测试');
    const payload = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(Object.keys(payload).sort()).toEqual(['model', 'n', 'prompt']);
  });

  it('uses PNG defaults without a JPEG-only compression option', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: png }] }));
    await generateImage(env, { ...base, image_adapter: 'openai' }, '合成测试');
    const payload = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ size: 'auto', quality: 'auto', output_format: 'png' });
    expect(payload).not.toHaveProperty('output_compression');
  });

  it('validates new non-secret fields while keeping existing models and schedule', () => {
    const config = validateConfig({ image_adapter: 'openai', image_size: '1536x1024', image_quality: 'medium', image_format: 'jpeg' }, base);
    expect(config).toMatchObject({ image_model: base.image_model, image_adapter: 'openai', image_size: '1536x1024', image_quality: 'medium', image_format: 'jpeg', schedule: DEFAULT_SCHEDULE });
    for (const [key, value] of Object.entries({ image_adapter: 'unknown', image_size: '9999x9999', image_quality: 'premium', image_format: 'svg', AI_IMAGE_API_KEY: 'not-allowed' })) {
      expect(() => validateConfig({ [key]: value }, base)).toThrow();
    }
    expect(() => validateConfig({ image_adapter: 'openai', image_base_url: 'https://image.example.com/v1' }, base)).toThrow('OpenAI 图片模式须使用');
  });

  it('reads legacy configuration with compatible defaults rather than selecting a paid model', async () => {
    const localEnv: any = { DB: { prepare: () => ({ first: async () => ({ config_json: JSON.stringify({ image_model: 'legacy-model', image_base_url: 'https://image.example.com/v1', image_format: 'invalid' }) }) }) } };
    expect(await readConfig(localEnv)).toMatchObject({ image_adapter: 'compatible', image_size: 'auto', image_quality: 'auto', image_format: 'png', image_model: 'legacy-model' });
  });

  it.each([
    [401, '', 'API Key 无效'], [403, '', '组织验证'], [404, '', '图片模型或接口不存在'],
    [429, 'insufficient_quota', '额度或预算不足'], [429, 'rate_limit_exceeded', '限流'],
    [400, 'moderation_blocked', '安全检查'], [400, '', '图片参数或模型不支持'],
  ])('diagnoses HTTP %s safely without persisting credentials', async (status, code, hint) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: { code, message: `server echoed ${env.AI_IMAGE_API_KEY} Bearer another-credential https://images.example.com/a.png?signature=synthetic-signature` } }, { status: Number(status) }));
    try { await generateImage(env, { ...base, image_adapter: 'openai' }, '合成测试'); throw new Error('must fail'); }
    catch (error) {
      expect(error).toBeInstanceOf(ContentError);
      expect((error as Error).message).toContain(String(hint));
      const snapshot = (error as ContentError).outputSnapshot || '';
      expect(snapshot).not.toContain(env.AI_IMAGE_API_KEY);
      expect(snapshot).not.toContain('another-credential');
      expect(snapshot).not.toContain('synthetic-signature');
    }
  });

  it('marks network failures as unknown billing and never retries automatically', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('timeout'));
    await expect(generateImage(env, { ...base, image_adapter: 'openai' }, '合成测试')).rejects.toThrow('计费结果未知');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed base64 and does not persist image data as failure evidence', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: '*not-base64*' }] }));
    await expect(generateImage(env, base, '合成测试')).rejects.toThrow('base64 数据无效');
  });

  it('rejects non-image output and oversized streamed data', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] }));
    await expect(generateImage(env, base, '合成测试')).rejects.toThrow('真实图片');
    vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(16 * 1024 * 1024 + 1)); controller.close(); } })));
    await expect(generateImage(env, base, '合成测试')).rejects.toThrow('AI 输出过大');
  });

  it('rejects a mismatched official endpoint before sending credentials', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not call'));
    await expect(generateImage(env, { ...base, image_adapter: 'openai', image_base_url: 'https://image.example.com/v1' }, '合成测试')).rejects.toThrow('API 地址无效');
    expect(spy).not.toHaveBeenCalled();
  });
});
