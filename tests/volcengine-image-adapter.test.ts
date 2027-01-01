import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configuredService, DEFAULT_SCHEDULE, generateImage, IMAGE_OPTIONS,
  readConfig, ServiceConfig, validateConfig, VOLCENGINE_IMAGE_BASE_URL,
} from '../functions/_shared/ai-content-ai';
import { ContentError } from '../functions/_shared/ai-content';

// Synthetic fixtures only. Every generation/download is intercepted by fetch.
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
const jpeg = new Uint8Array([255, 216, 255, 224, ...new Array(16).fill(0), 255, 217]);
const webp = new Uint8Array(Buffer.from('RIFF0000WEBPVP8 00000000'));
const signedURL = 'https://synthetic-image.tos-cn-beijing.volces.com/image.png?signature=synthetic-signature&token=synthetic-token';
const env: any = { AI_IMAGE_API_KEY: 'synthetic-volcengine-secret' };
const base: ServiceConfig = {
  text_model: '', text_base_url: '', image_adapter: 'volcengine',
  image_model: 'doubao-seedream-5-5-261028', image_base_url: VOLCENGINE_IMAGE_BASE_URL,
  schedule: DEFAULT_SCHEDULE,
};
function mockDownload(bytes = png, headers: Record<string, string> = {}) {
  return vi.spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected fetch in synthetic image test'))
    .mockResolvedValueOnce(Response.json({ data: [{ url: signedURL, size: '2K', output_format: 'png', background: 'auto' }] }))
    .mockResolvedValueOnce(new Response(bytes, { headers }));
}
async function failure(config: ServiceConfig = base): Promise<ContentError> {
  try { await generateImage(env, config, '合成弹簧概念配图'); }
  catch (error) {
    expect(error).toBeInstanceOf(ContentError);
    return error as ContentError;
  }
  throw new Error('expected failure');
}
afterEach(() => vi.restoreAllMocks());

describe('Volcengine Seedream image configuration', () => {
  it('adds validated options without selecting a provider or paid model for legacy config', async () => {
    expect(IMAGE_OPTIONS.image_adapter).toContain('volcengine');
    expect(IMAGE_OPTIONS.image_watermark).toEqual([true, false]);
    const localEnv: any = {
      DB: { prepare: () => ({ first: async () => ({ config_json: JSON.stringify({ image_model: 'synthetic-legacy-model', image_base_url: 'https://image.example.com/v1' }) }) }) },
    };
    expect(await readConfig(localEnv)).toMatchObject({
      image_adapter: 'compatible', image_size: 'auto', image_quality: 'auto', image_format: 'png',
      image_background: 'auto', image_watermark: true, image_model: 'synthetic-legacy-model',
    });
    expect(validateConfig({}, { ...base, image_adapter: undefined })).toMatchObject({
      image_adapter: 'compatible', image_background: 'auto', image_watermark: true,
    });
  });

  it('defaults malformed persisted options and retains explicit false watermark', async () => {
    const localEnv = (value: object): any => ({ DB: { prepare: () => ({ first: async () => ({ config_json: JSON.stringify(value) }) }) } });
    expect(await readConfig(localEnv({ ...base, image_background: 'invalid', image_watermark: 'false', image_size: '3K' }))).toMatchObject({
      image_background: 'auto', image_watermark: true, image_size: 'auto',
    });
    expect(await readConfig(localEnv({ ...base, image_background: 'transparent', image_watermark: false }))).toMatchObject({
      image_background: 'transparent', image_watermark: false,
    });
  });

  it.each(['auto', '1K', '1.5K', '2K', '1024x1024', '1536x1024', '1024x1536'] as const)('accepts official size %s', image_size => {
    expect(validateConfig({ image_size }, base).image_size).toBe(image_size);
  });

  it.each([
    ['image_background', 'solid'], ['image_watermark', 'false'], ['image_watermark', 0],
    ['image_size', '3K'], ['image_format', 'svg'], ['AI_IMAGE_API_KEY', 'synthetic-not-allowed'],
  ])('rejects invalid or secret config %s', (field, value) => {
    expect(() => validateConfig({ [field]: value }, base)).toThrow(ContentError);
  });

  it('accepts PNG transparency and JPEG opaque/auto backgrounds', () => {
    expect(validateConfig({ image_background: 'transparent', image_format: 'png', image_watermark: false }, base)).toMatchObject({ image_background: 'transparent', image_format: 'png', image_watermark: false });
    for (const image_background of ['auto', 'opaque']) {
      expect(validateConfig({ image_background, image_format: 'jpeg' }, base).image_format).toBe('jpeg');
    }
    expect(() => validateConfig({ image_format: 'webp' }, base)).toThrow('仅支持 PNG 或 JPEG');
    expect(() => validateConfig({ image_format: 'jpeg', image_background: 'transparent' }, base)).toThrow('透明背景必须使用 PNG');
  });

  it.each([
    'https://api.openai.com/v1', 'https://ark.cn-beijing.volces.com.evil.example/api/v3',
    'https://ark.cn-beijing.volces.com/api/v4', 'https://ark.cn-beijing.volces.com/api/v3?api_key=synthetic-secret',
    'https://ark.cn-beijing.volces.com/api/v3#synthetic-secret', 'http://ark.cn-beijing.volces.com/api/v3',
  ])('rejects wrong official root before sending credentials: %s', async image_base_url => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not call'));
    expect(() => validateConfig({ image_base_url }, base)).toThrow(ContentError);
    const error = await failure({ ...base, image_base_url });
    expect(error.message).not.toContain('synthetic-secret');
    expect(spy).not.toHaveBeenCalled();
  });

  it('permits the official root and enforces format on persisted/direct config before fetch', async () => {
    expect(configuredService(base, env, 'image')).toEqual({ key: env.AI_IMAGE_API_KEY, model: base.image_model, base: VOLCENGINE_IMAGE_BASE_URL });
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not call'));
    expect((await failure({ ...base, image_format: 'webp' })).message).toContain('仅支持 PNG 或 JPEG');
    expect((await failure({ ...base, image_format: 'jpeg', image_background: 'transparent' })).message).toContain('透明背景必须使用 PNG');
    expect(spy).not.toHaveBeenCalled();
  });

  it.each(['1K', '1.5K', '2K'] as const)('never sends Seedream size %s to OpenAI', async image_size => {
    const openai: ServiceConfig = { ...base, image_adapter: 'openai', image_base_url: 'https://api.openai.com/v1' };
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not call'));
    expect(() => validateConfig({ image_size }, openai)).toThrow('不支持 Seedream 尺寸档位');
    expect((await failure({ ...openai, image_size })).message).toContain('不支持 Seedream 尺寸档位');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Volcengine single-image request and bytes', () => {
  it('sends only supported Seedream parameters with defaults and safe prompt', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const spy = mockDownload();
    const result = await generateImage(env, base, '合成弹簧概念配图');
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe(`${VOLCENGINE_IMAGE_BASE_URL}/images/generations`);
    const payload = JSON.parse(String(init?.body));
    expect(Object.keys(payload).sort()).toEqual(['model', 'prompt', 'size', 'response_format', 'output_format', 'background', 'stream', 'watermark'].sort());
    expect(payload).not.toHaveProperty('thinking');
    expect(payload).not.toHaveProperty('reasoning_effort');
    expect(payload).toMatchObject({ model: 'doubao-seedream-5-5-261028', size: '2K', response_format: 'url', output_format: 'png', background: 'auto', stream: false, watermark: true });
    expect(payload.prompt).toContain('合成弹簧概念配图');
    expect(payload.prompt).toContain('不要虚构真实厂房');
    expect(payload.prompt).toContain('概念示意图');
    expect(init?.redirect).toBe('manual');
    expect((init?.headers as any).Authorization).toBe(`Bearer ${env.AI_IMAGE_API_KEY}`);
    expect(timeout).toHaveBeenCalledWith(180000);
    expect(timeout).toHaveBeenCalledWith(30000);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ model: base.image_model, mime: 'image/png', bytes: png });
    expect(result.output).toMatchObject({ adapter: 'volcengine', parameters: { background: 'auto', watermark: true, size: '2K' }, bytes: png.length });
    expect(JSON.stringify(result.output)).not.toContain('signature');
    expect(JSON.stringify(result.output)).not.toContain(env.AI_IMAGE_API_KEY);
  });

  it.each(['1K', '1.5K', '2K', '1024x1024', '1536x1024', '1024x1536'] as const)('passes size %s through unchanged', async image_size => {
    const spy = mockDownload();
    await generateImage(env, { ...base, image_size }, '合成测试');
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body)).size).toBe(image_size);
  });

  it.each(['auto', 'opaque', 'transparent'] as const)('passes background %s with explicit watermark false', async image_background => {
    const spy = mockDownload();
    await generateImage(env, { ...base, image_background, image_watermark: false, image_quality: 'high' }, '合成测试');
    const payload = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({ background: image_background, watermark: false, output_format: 'png', stream: false });
    for (const unsupported of ['n', 'quality', 'output_compression', 'image', 'layer_decomposition', 'sequential_image_generation']) {
      expect(payload).not.toHaveProperty(unsupported);
    }
  });

  it('downloads without Authorization and trusts actual JPEG magic rather than Content-Type or requested format', async () => {
    const spy = mockDownload(jpeg, { 'content-type': 'image/png' });
    const result = await generateImage(env, { ...base, image_format: 'jpeg', image_background: 'opaque' }, '合成测试');
    expect(result.bytes).toEqual(jpeg);
    expect(result.mime).toBe('image/jpeg');
    expect(spy.mock.calls[1][0]).toBe(signedURL);
    expect(spy.mock.calls[1][1]?.headers).toBeUndefined();
    expect(spy.mock.calls[1][1]?.redirect).toBe('manual');
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body))).toMatchObject({ output_format: 'jpeg', background: 'opaque' });
  });

  it('does not add Seedream parameters to OpenAI or compatible payloads', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: [{ b64_json: Buffer.from(png).toString('base64') }] }));
    await generateImage(env, { ...base, image_adapter: 'openai', image_base_url: 'https://api.openai.com/v1', image_background: 'transparent', image_watermark: false }, '合成测试');
    const openaiPayload = JSON.parse(String(spy.mock.calls[0][1]?.body));
    expect(Object.keys(openaiPayload).sort()).toEqual(['model', 'prompt', 'n', 'size', 'quality', 'output_format'].sort());
    await generateImage(env, { ...base, image_adapter: 'compatible', image_size: '1.5K', image_format: 'webp', image_background: 'transparent', image_watermark: false }, '合成测试');
    expect(Object.keys(JSON.parse(String(spy.mock.calls[1][1]?.body))).sort()).toEqual(['model', 'n', 'prompt']);
  });

  it('sanitizes revised prompt and restricts returned usage to finite numeric metrics', async () => {
    const spy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: [{ url: signedURL, revised_prompt: `${env.AI_IMAGE_API_KEY} Bearer synthetic-other-secret ${signedURL}` }], usage: { generated_images: 1, total_tokens: 20, unsafe: 'synthetic-other-secret', nested: { url: signedURL } } }))
      .mockResolvedValueOnce(new Response(png));
    const result = await generateImage(env, base, '合成测试');
    expect((result.output as any).usage).toEqual({ generated_images: 1, total_tokens: 20 });
    for (const secret of [env.AI_IMAGE_API_KEY, 'synthetic-other-secret', 'synthetic-signature', 'synthetic-token']) {
      expect(JSON.stringify(result.output)).not.toContain(secret);
    }
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

const officialErrors = [
  [401, 'AuthenticationError', 'API Key 无效'],
  [403, 'OperationDenied.ServiceNotOpen', '尚未开通'],
  [403, 'OperationDenied.ServiceOverdue', '欠费'],
  [403, 'AccountOverdueError', '欠费'],
  [403, 'AccessDenied', '访问权限'],
  [404, 'ModelNotOpen', '尚未开通'],
  [404, 'InvalidEndpointOrModel.NotFound', '不存在'],
  [404, 'InvalidEndpointOrModel.ModelIDAccessDisabled', 'ep-id'],
  [429, 'ModelAccountIpmRateLimitExceeded', '限流'],
  [429, 'RateLimitExceeded.Model', '限流'],
  [429, 'QuotaExceeded', '额度或排队上限'],
  [429, 'AccountQuotaExceeded', '额度或排队上限'],
  [400, 'InputTextSensitiveContentDetected', '安全检查'],
  [400, 'OutputImageSensitiveContentDetected', '安全检查'],
  [400, 'SensitiveContentDetected', '安全检查'],
  [400, 'InputTextRiskDetection', '安全检查'],
  [400, 'OutputImageContentSecurityDetectionError', '安全检查'],
  [400, 'InvalidParameter.Size', '图片参数'],
] as const;
const errorMessage = `${env.AI_IMAGE_API_KEY} Bearer synthetic-other-secret ${signedURL}`;

describe('Volcengine safe errors, billing uncertainty and no automatic retries', () => {
  it.each(officialErrors)('diagnoses HTTP %s / %s without leaking provider text', async (status, code, hint) => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: { code, message: errorMessage } }, { status }));
    const error = await failure();
    expect(error.message).toContain(hint);
    expect(error.message).not.toContain(code);
    expect(error.message).not.toContain('OpenAI');
    expect(error.message).not.toContain('ChatGPT');
    for (const secret of [env.AI_IMAGE_API_KEY, 'synthetic-other-secret', 'synthetic-signature', 'synthetic-token']) {
      expect(error.message).not.toContain(secret);
      expect(error.outputSnapshot).not.toContain(secret);
    }
    expect(error.outputSnapshot).toContain('[redacted]');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(officialErrors)('diagnoses HTTP 200 embedded %s / %s case-insensitively', async (_status, code, hint) => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: { code: code.toUpperCase(), message: errorMessage } }));
    const error = await failure();
    expect(error.message).toContain(hint);
    expect(error.message).not.toContain('缺少图片');
    expect(error.message).not.toContain('OpenAI');
    expect(error.message).not.toContain(code.toUpperCase());
    for (const secret of [env.AI_IMAGE_API_KEY, 'synthetic-other-secret', 'synthetic-signature', 'synthetic-token']) {
      expect(error.outputSnapshot).not.toContain(secret);
      expect(error.message).not.toContain(secret);
    }
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('rejects data[0].error even alongside a URL and does not download or retry', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ url: signedURL, error: { code: 'OutputImageSensitiveContentDetected', message: errorMessage } }] }));
    const error = await failure();
    expect(error.message).toContain('安全检查');
    expect(error.outputSnapshot).not.toContain('synthetic-signature');
    expect(error.outputSnapshot).not.toContain(env.AI_IMAGE_API_KEY);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does not equate quotas with overdue billing or echo unknown provider codes', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ error: { code: 'AccountQuotaExceeded' } }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'synthetic-unknown-code', message: errorMessage } }));
    expect((await failure()).message).not.toContain('欠费');
    const error = await failure();
    expect(error.message).toContain('计费结果未知');
    expect(error.message).not.toContain('synthetic-unknown-code');
    expect(spy).toHaveBeenCalledTimes(2); // Two explicit user requests, no retries.
  });

  it('labels interrupted generation as unknown billing without leaking low-level errors or retrying', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error(`synthetic low-level ${env.AI_IMAGE_API_KEY} ${signedURL}`));
    const error = await failure();
    expect(error.message).toContain('计费结果未知');
    expect(error.message).toContain('不要自动重试');
    expect(error.message).not.toContain('synthetic');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('labels response-read failures as unknown billing and never retries', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream({ start(controller) { controller.error(new Error(`stream failure ${signedURL}`)); } })));
    const error = await failure();
    expect(error.message).toContain('计费结果未知');
    expect(error.message).not.toContain('synthetic-signature');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(['network', 'http', 'stream', 'unsafe-url'] as const)('reports %s download failure as potentially billed with no signed URL leakage', async mode => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ data: [{ url: mode === 'unsafe-url' ? 'http://localhost/private?signature=synthetic-signature' : signedURL }] }));
    if (mode === 'network') spy.mockRejectedValueOnce(new Error(`fetch failed ${signedURL}`));
    if (mode === 'http') spy.mockResolvedValueOnce(new Response('synthetic', { status: 403 }));
    if (mode === 'stream') spy.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new Error(`fetch failed ${signedURL}`)); } })));
    const error = await failure();
    expect(error.message).toContain('下载失败，生成可能已计费，不自动重试');
    expect(error.message).not.toContain('signature');
    expect(error.message).not.toContain('fetch failed');
    expect(error.outputSnapshot).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(mode === 'unsafe-url' ? 1 : 2);
  });

  it.each(['declared', 'streamed'] as const)('rejects images over 5MB (%s) without retry', async mode => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ data: [{ url: signedURL }] }));
    spy.mockResolvedValueOnce(mode === 'declared'
      ? new Response(png, { headers: { 'content-length': String(5 * 1024 * 1024 + 1) } })
      : new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 1)); controller.close(); } })));
    expect((await failure()).message).toContain('超过 5MB');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it.each([new Uint8Array(), new Uint8Array(Buffer.from('synthetic not an image')), webp])('rejects empty/nonimage/unsupported real magic despite PNG headers', async bytes => {
    const spy = mockDownload(bytes, { 'content-type': 'image/png' });
    const error = await failure();
    expect(error.message).toMatch(/为空|真实图片/);
    expect(error.outputSnapshot).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
