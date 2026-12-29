import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { aiContentApi, type AIConfig } from '../frontend/src/lib/aiContentApi';
import {
  applyVolcengineImagePreset, switchImageAdapter, setImageBackground, setImageFormat,
  VOLCENGINE_IMAGE_BASE_URL, VOLCENGINE_IMAGE_MODEL,
} from '../frontend/src/lib/aiImageProviders';

vi.mock('../frontend/src/lib/adminApi', () => ({ getToken: () => null, clearToken: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); });

const initial = (): AIConfig => ({
  text_configured: false, image_configured: false,
  text_model: 'synthetic-text-model', text_base_url: 'https://text.example.com/v1',
  image_model: 'synthetic-existing-image-model', image_base_url: 'https://image.example.com/v1',
  image_adapter: 'compatible', image_size: 'auto', image_quality: 'high', image_format: 'webp',
  schedule: { weekdays: [2, 4], time: '11:35', timezone: 'Asia/Shanghai', enabled: false },
});

describe('Pure image provider prefill and output normalization', () => {
  it('prefills only user-specified Volcengine image options without mutation or network', () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not call AI'));
    const config = { ...initial(), facts: [{ statement: 'Synthetic confirmed fact', confirmed: true }] };
    const before = structuredClone(config);
    const result = applyVolcengineImagePreset(config);
    expect(result).toMatchObject({
      image_adapter: 'volcengine', image_base_url: VOLCENGINE_IMAGE_BASE_URL,
      image_model: VOLCENGINE_IMAGE_MODEL, image_size: '2K', image_format: 'jpeg',
      image_background: 'opaque', image_watermark: true,
    });
    expect(VOLCENGINE_IMAGE_BASE_URL).toBe('https://ark.cn-beijing.volces.com/api/v3');
    expect(VOLCENGINE_IMAGE_MODEL).toBe('doubao-seedream-5-5-261028');
    expect(result.text_model).toBe(before.text_model); expect(result.text_base_url).toBe(before.text_base_url);
    expect(result.schedule).toBe(config.schedule); expect(result.facts).toBe(config.facts);
    expect(result.schedule.enabled).toBe(false); expect(result.image_quality).toBe('high');
    expect(config).toEqual(before); expect(result).not.toBe(config); expect(spy).not.toHaveBeenCalled();
  });

  it('maps legacy OpenAI sizes and webp to legal Seedream options without choosing model or address', () => {
    for (const size of ['auto', '1024x1024', '1536x1024', '1024x1536'] as const) {
      const config = { ...initial(), image_size: size };
      const result = switchImageAdapter(config, 'volcengine');
      expect(result).toMatchObject({ image_adapter: 'volcengine', image_size: '2K', image_format: 'jpeg', image_background: 'opaque', image_watermark: true });
      expect(result.image_model).toBe(config.image_model); expect(result.image_base_url).toBe(config.image_base_url);
      expect(result.schedule).toBe(config.schedule); expect(config.image_format).toBe('webp');
    }
  });

  it('retains supported Seedream sizes, PNG, background and an explicitly disabled watermark', () => {
    for (const size of ['1K', '1.5K', '2K'] as const) {
      expect(switchImageAdapter({ ...initial(), image_size: size, image_format: 'png', image_background: 'auto', image_watermark: false }, 'volcengine'))
        .toMatchObject({ image_size: size, image_format: 'png', image_background: 'auto', image_watermark: false });
    }
  });

  it('maps Seedream sizes back to legal OpenAI/compatible sizes while retaining both models and schedule', () => {
    const seedream = applyVolcengineImagePreset(initial());
    for (const adapter of ['openai', 'compatible'] as const) {
      const result = switchImageAdapter(seedream, adapter);
      expect(result.image_adapter).toBe(adapter);
      expect(result.image_size).toBe(adapter === 'openai' ? '1536x1024' : 'auto');
      expect(result.image_model).toBe(VOLCENGINE_IMAGE_MODEL); expect(result.text_model).toBe(seedream.text_model);
      expect(result.schedule).toBe(seedream.schedule); expect(result.image_format).toBe('jpeg');
    }
    expect(switchImageAdapter({ ...initial(), image_size: '1024x1536' }, 'openai').image_size).toBe('1024x1536');
    expect(switchImageAdapter(initial(), 'openai').image_format).toBe('webp');
  });

  it('forces PNG on transparent background and returns to opaque when JPEG is selected', () => {
    const config = applyVolcengineImagePreset(initial());
    const transparent = setImageBackground(config, 'transparent');
    expect(transparent).toMatchObject({ image_background: 'transparent', image_format: 'png' });
    expect(config).toMatchObject({ image_background: 'opaque', image_format: 'jpeg' });
    expect(setImageFormat(transparent, 'jpeg')).toMatchObject({ image_background: 'opaque', image_format: 'jpeg' });
    expect(setImageFormat(transparent, 'png')).toMatchObject({ image_background: 'transparent', image_format: 'png' });
    expect(setImageFormat(transparent, 'webp')).toMatchObject({ image_background: 'opaque', image_format: 'jpeg' });
    expect(setImageBackground(transparent, 'auto').image_background).toBe('auto');
    expect(switchImageAdapter({ ...config, image_format: 'webp', image_background: 'transparent' }, 'volcengine').image_format).toBe('png');
  });
});

describe('Image settings non-secret request and UI contract', () => {
  const settings = readFileSync(new URL('../frontend/src/pages/admin/AIContentSettings.tsx', import.meta.url), 'utf8');
  it('saves background and both true/false watermark values while dropping secret and status extras', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ success: true }));
    for (const watermark of [true, false]) {
      const config = { ...applyVolcengineImagePreset(initial()), image_watermark: watermark,
        AI_IMAGE_API_KEY: 'SYNTHETIC_SECRET_MARKER', api_key: 'SYNTHETIC_SECRET_MARKER',
        image_config_missing: ['missing secret'], r2_configured: false,
      };
      await aiContentApi.saveConfig(config);
      const [url, options] = spy.mock.calls.at(-1)!;
      expect(url).toBe('/api/admin/ai-content/config'); expect(options?.method).toBe('PUT');
      const serialized = String(options?.body), payload = JSON.parse(serialized);
      expect(payload).toEqual({
        text_model: config.text_model, text_base_url: config.text_base_url,
        image_model: config.image_model, image_base_url: config.image_base_url,
        image_adapter: 'volcengine', image_size: '2K', image_quality: 'high', image_format: 'jpeg',
        image_background: 'opaque', image_watermark: watermark, schedule: config.schedule,
      });
      expect(serialized).not.toContain('SYNTHETIC_SECRET_MARKER');
      for (const field of ['AI_IMAGE_API_KEY', 'api_key', 'image_configured', 'text_configured', 'image_config_missing', 'r2_configured']) expect(payload).not.toHaveProperty(field);
    }
  });

  it('keeps legacy config requests free of absent optional image fields', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ success: true }));
    const { image_adapter, image_size, image_quality, image_format, ...legacy } = initial();
    await aiContentApi.saveConfig(legacy);
    const payload = JSON.parse(String(spy.mock.calls[0][1]?.body));
    for (const field of ['image_adapter', 'image_size', 'image_quality', 'image_format', 'image_background', 'image_watermark']) expect(payload).not.toHaveProperty(field);
  });

  it('keeps OpenAI prefill model-neutral and resets its complete legal output options', () => {
    const preset = settings.slice(settings.indexOf('const applyOpenAIImagesPreset'), settings.indexOf('return <div'));
    for (const field of ["image_adapter: 'openai'", "image_base_url: 'https://api.openai.com/v1'", "image_size: '1536x1024'", "image_quality: 'medium'", "image_format: 'jpeg'", "image_background: 'auto'"]) expect(preset).toContain(field);
    expect(preset).not.toMatch(/(?:text|image)_model:/);
    expect(preset).toContain('Seedream名称'); expect(preset).not.toContain('aiContentApi.');
  });

  it('exposes only Volcengine background/watermark and preserves mobile, manual and non-secret guidance', () => {
    for (const text of [
      '火山引擎Seedream预设', 'https://docs.volcengine.com/docs/ark/image-generation-api',
      '用户指定', 'model或ep-id', '24小时', '自动转存R2', '不直接使用临时外链封面',
      '仅文生图', '不开启图层拆分', '不传image参考输入', '旧OpenAI密钥替换为火山密钥',
      'ChatGPT会员不替代API Key', '不接受或回显任何密钥', '兼容模式默认不发送尺寸、质量、格式额外参数',
      "config.image_adapter === 'volcengine' && <>", '[&_select]:text-base', 'min-w-0',
    ]) expect(settings).toContain(text);
    expect(settings).not.toMatch(/type=["']password["']/);
  });
});
