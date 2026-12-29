import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { aiContentApi, type AIConfig } from '../frontend/src/lib/aiContentApi';
import { applyVolcengineImagePreset } from '../frontend/src/lib/aiImageProviders';
import {
  applyVolcengineTextPreset, aiServiceConfigMissing, aiServiceEndpoint,
  VOLCENGINE_TEXT_MODEL, VOLCENGINE_TEXT_BASE_URL, VOLCENGINE_QUICK_START_URL,
  AI_CONFIG_COMPLETE_MESSAGE,
} from '../frontend/src/lib/aiServiceProviders';

vi.mock('../frontend/src/lib/adminApi', () => ({ getToken: () => null, clearToken: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

const initial = (): AIConfig => ({
  text_configured: false, image_configured: false,
  text_model: '', text_base_url: '', image_model: 'synthetic-image-model', image_base_url: 'https://image.example.com/v1',
  image_adapter: 'compatible', image_size: 'auto', image_quality: 'high', image_format: 'webp',
  schedule: { weekdays: [2, 4], time: '11:35', timezone: 'Asia/Shanghai', enabled: false },
});
const read = (name: string) => readFileSync(new URL(`../frontend/src/${name}`, import.meta.url), 'utf8');
const settings = read('pages/admin/AIContentSettings.tsx');
const edit = read('pages/admin/AIContentEdit.tsx');
const providers = read('lib/aiServiceProviders.ts');

describe('Pure Ark text preset and non-secret diagnostics', () => {
  it('changes only text model/root, retains every other field and never calls or saves anything', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network permitted'));
    const config = { ...initial(), facts: [{ statement: 'Synthetic fact', confirmed: true }], r2_configured: false };
    const before = structuredClone(config);
    const result = applyVolcengineTextPreset(config);
    expect(result).toEqual({ ...before, text_model: 'doubao-seed-2-2-turbo-261215', text_base_url: 'https://ark.cn-beijing.volces.com/api/v3' });
    expect(VOLCENGINE_TEXT_MODEL).toBe(result.text_model); expect(VOLCENGINE_TEXT_BASE_URL).toBe(result.text_base_url);
    expect(result).not.toBe(config); expect(config).toEqual(before);
    expect(result.schedule).toBe(config.schedule); expect(result.facts).toBe(config.facts);
    expect(result.image_model).toBe(config.image_model); expect(result.schedule.enabled).toBe(false);
    expect(result).not.toHaveProperty('AI_TEXT_API_KEY'); expect(result).not.toHaveProperty('api_key');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(providers).not.toMatch(/\b(?:fetch|localStorage|sessionStorage)\s*[.(]|aiContentApi\./);
  });

  it('accepts the minimal text shape and never defaults models until explicitly called', () => {
    const config = { text_model: '', text_base_url: '' };
    expect(applyVolcengineTextPreset(config)).toEqual({ text_model: VOLCENGINE_TEXT_MODEL, text_base_url: VOLCENGINE_TEXT_BASE_URL });
    expect(config).toEqual({ text_model: '', text_base_url: '' });
    expect(settings).not.toMatch(/useState<AIConfig[^\n]*(?:doubao|VOLCENGINE)/);
  });

  it('composes the existing image preset with text while retaining scheduling and facts', () => {
    const config = { ...initial(), facts: ['Synthetic fact'] };
    const result = applyVolcengineImagePreset(applyVolcengineTextPreset(config));
    expect(result).toMatchObject({ text_model: VOLCENGINE_TEXT_MODEL, text_base_url: VOLCENGINE_TEXT_BASE_URL, image_model: 'doubao-seedream-5-5-261028', image_adapter: 'volcengine', image_format: 'jpeg', image_background: 'opaque' });
    expect(result.schedule).toBe(config.schedule); expect(result.facts).toBe(config.facts);
    expect(config.text_model).toBe(''); expect(config.image_model).toBe('synthetic-image-model');
  });

  it('shows exact server gaps and local missing fields before saving without guessing secrets', () => {
    const reported = ['AI_TEXT_API_KEY（Cloudflare服务端密钥）', '文本模型', '文本API地址'];
    const config = { ...initial(), text_config_missing: reported };
    expect(aiServiceConfigMissing(config, 'text')).toEqual(reported);
    expect(aiServiceConfigMissing({ ...config, text_model: 'typed-model' }, 'text', true)).toEqual([reported[0], '文本API地址']);
    expect(aiServiceConfigMissing(applyVolcengineTextPreset(config), 'text', true)).toEqual([reported[0]]);
    expect(reported).toHaveLength(3);
    expect(aiServiceConfigMissing({ ...config, text_model: '', text_base_url: '', text_config_missing: ['text_model', 'text_base_url'] }, 'text')).toEqual(['text_model', 'text_base_url']);
  });

  it('keeps old boolean-only deployments honest and separates image/R2 from text', () => {
    expect(aiServiceConfigMissing(applyVolcengineTextPreset(initial()), 'text').join('')).toContain('AI_TEXT_API_KEY');
    const config = { ...applyVolcengineTextPreset(initial()), text_configured: true, text_config_missing: [], image_config_missing: ['AI_IMAGE_API_KEY'], r2_configured: false };
    expect(aiServiceConfigMissing(config, 'text')).toEqual([]);
    expect(aiServiceConfigMissing(config, 'image')).toEqual(['AI_IMAGE_API_KEY']);
    expect(AI_CONFIG_COMPLETE_MESSAGE).toBe('配置项已齐全（实际可用性以生成结果为准）');
  });

  it('constructs final Chat and image endpoints without calling either API', () => {
    expect(aiServiceEndpoint(`${VOLCENGINE_TEXT_BASE_URL}/`, 'text')).toBe(`${VOLCENGINE_TEXT_BASE_URL}/chat/completions`);
    expect(aiServiceEndpoint(VOLCENGINE_TEXT_BASE_URL, 'image')).toBe(`${VOLCENGINE_TEXT_BASE_URL}/images/generations`);
    expect(aiServiceEndpoint('', 'text')).toBe('尚未填写服务根');
    expect(VOLCENGINE_QUICK_START_URL).toBe('https://docs.volcengine.com/docs/ark/quick-start');
  });

  it.each(['/chat/completions', '/images/generations', '/responses'])('displays canonical endpoints for exact official %s curl URLs', path => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('display must not call a provider'));
    for (const trailing of ['', '/']) {
      expect(aiServiceEndpoint(`${VOLCENGINE_TEXT_BASE_URL}${path}${trailing}`, 'text')).toBe(`${VOLCENGINE_TEXT_BASE_URL}/chat/completions`);
      expect(aiServiceEndpoint(`${VOLCENGINE_TEXT_BASE_URL}${path}${trailing}`, 'image')).toBe(`${VOLCENGINE_TEXT_BASE_URL}/images/generations`);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('never rewrites similar hosts, other provider paths or unsafe official addresses', () => {
    const inputs = [
      'https://ark.cn-beijing.volces.com.evil.example/api/v3/chat/completions',
      'https://other.example.com/api/v3/images/generations',
      'http://ark.cn-beijing.volces.com/api/v3/chat/completions',
      'https://synthetic-user:synthetic-password@ark.cn-beijing.volces.com/api/v3/responses',
      'https://ark.cn-beijing.volces.com:8443/api/v3/chat/completions',
      `${VOLCENGINE_TEXT_BASE_URL}/responses?`, `${VOLCENGINE_TEXT_BASE_URL}/responses#`,
      `${VOLCENGINE_TEXT_BASE_URL}/chat/completions/extra`, `${VOLCENGINE_TEXT_BASE_URL}/images/generations//`,
    ];
    for (const input of inputs) expect(aiServiceEndpoint(input, 'text')).toBe(`${input.replace(/\/+$/, '')}/chat/completions`);
  });
});

describe('Config API save allowlist', () => {
  it('drops text_config_missing, all statuses and secrets while preserving non-secret fields', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ success: true }));
    const config = { ...applyVolcengineTextPreset(initial()), text_config_missing: ['AI_TEXT_API_KEY'], image_config_missing: ['AI_IMAGE_API_KEY'], r2_configured: false, source_configured: true, AI_TEXT_API_KEY: 'SYNTHETIC_PRIVATE_TEXT', AI_IMAGE_API_KEY: 'SYNTHETIC_PRIVATE_IMAGE', api_key: 'SYNTHETIC_PRIVATE_OTHER' };
    await aiContentApi.saveConfig(config);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe('/api/admin/ai-content/config');
    expect(spy.mock.calls[0][1]?.method).toBe('PUT');
    const body = String(spy.mock.calls[0][1]?.body), payload = JSON.parse(body);
    expect(payload).toEqual({ text_model: config.text_model, text_base_url: config.text_base_url, image_model: config.image_model, image_base_url: config.image_base_url, schedule: config.schedule, image_adapter: 'compatible', image_size: 'auto', image_quality: 'high', image_format: 'webp' });
    for (const key of ['text_config_missing', 'image_config_missing', 'text_configured', 'image_configured', 'r2_configured', 'source_configured', 'AI_TEXT_API_KEY', 'AI_IMAGE_API_KEY', 'api_key']) expect(payload).not.toHaveProperty(key);
    expect(body).not.toContain('SYNTHETIC_PRIVATE');
  });

  it('still allows empty models and roots for the manual workflow', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ success: true }));
    await aiContentApi.saveConfig({ ...initial(), image_model: '', image_base_url: '' });
    expect(JSON.parse(String(spy.mock.calls[0][1]?.body))).toMatchObject({ text_model: '', text_base_url: '', image_model: '', image_base_url: '' });
    expect(read('lib/aiContentApi.ts')).toContain('text_config_missing?: string[]');
  });
});

describe('Settings and edit UI contracts', () => {
  it('provides the exact explicit presets with no paid calls or automatic save', () => {
    for (const text of ['火山引擎文本预设', '一键填入火山文本与图片预设', '火山引擎Seedream预设', '尚未保存/未调用API', '预填不代表鉴权或模型可用']) expect(settings).toContain(text);
    const prefill = settings.slice(settings.indexOf('const applyVolcengineTextsPreset'), settings.indexOf('const applyOpenAIImagesPreset'));
    expect(prefill).toContain('applyVolcengineImagePreset(applyVolcengineTextPreset(old))');
    expect(prefill).not.toContain('aiContentApi.');
  });

  it('rereads after save, diagnoses partial success and keeps failed reads unverified', () => {
    const save = settings.slice(settings.indexOf('const saveConfig'), settings.indexOf('const updateConfig'));
    expect(save.indexOf('await aiContentApi.saveConfig')).toBeLessThan(save.indexOf('const loaded = await loadConfig()'));
    expect(save).toContain('非密钥配置已保存，但尚缺');
    expect(save).toContain('非密钥配置已保存，但重新读取配置失败');
    expect(save).toContain("aiServiceConfigMissing(loaded, 'text')");
    expect(settings).toContain('setConfigVerified(false)'); expect(settings).toContain('configDirty');
    expect(settings).not.toContain('未配置 / 暂不可用（调用将显示503）');
    expect(settings).not.toContain('文本服务：{config.text_configured');
  });

  it('shows root/final endpoints, permissions and server-only secret locations without accepting keys', () => {
    for (const text of ['文本服务根', '图片服务根', '最终接口', '/chat/completions', '/images/generations', 'thinking disabled与json_object', '不强迁Responses', '模型权限', '变量和机密', 'AI_TEXT_API_KEY', 'AI_IMAGE_API_KEY', '文本不依赖R2', '火山引擎官方快速入门', 'VOLCENGINE_QUICK_START_URL']) expect(settings).toContain(text);
    expect(settings).not.toMatch(/type=["']password["']/);
    expect(settings).not.toMatch(/(?:Input|input)[^>]*(?:aria-label|name)=["'](?:AI_TEXT_API_KEY|AI_IMAGE_API_KEY)/);
  });

  it('refreshes config independently without discarding prompts and also on full refresh', () => {
    expect(edit).toContain('>刷新AI配置</Button>');
    expect(edit).toContain('>配置文字与图片AI</Link>');
    expect(edit).toContain('aria-label="配置AI图片服务"');
    const fullRefresh = edit.slice(edit.indexOf('const refresh ='), edit.indexOf('const refreshAIConfig'));
    expect(fullRefresh).toContain('void loadConfig()'); expect(fullRefresh).toContain('void load()');
    const configRefresh = edit.slice(edit.indexOf('const refreshAIConfig'), edit.indexOf('const download'));
    expect(configRefresh).toContain('void loadConfig()'); expect(configRefresh).not.toMatch(/\bload\(/);
    expect(configRefresh).not.toContain('setForm');
    expect(edit).toContain('const request = ++configRequestID.current');
    expect(edit).toContain('request !== configRequestID.current');
    expect(edit).toContain("aiServiceConfigMissing(config, 'text')");
    expect(edit).toContain("aiServiceConfigMissing(config, 'image')");
    expect(edit).not.toContain('AI服务已配置');
    expect(edit).not.toMatch(/disabled=\{[^}]*\b(?:text_configured|image_configured|r2_configured)\b/);
  });

  it('requires text API billing consent for process/translate and only missing-English submit review', () => {
    expect(edit).toContain('确认调用文本API整理文章（可能收费）');
    expect(edit).toContain('确认调用文本API重新翻译英文（可能收费）');
    expect(edit).toContain("submit_review: missingEnglishFields(content).length ?");
    expect(edit).toContain('提交审核将自动调用文本API翻译（可能收费）');
    expect(edit).toMatch(/submit_review: missingEnglishFields\(content\)\.length \? [^\n]+ : undefined/);
    expect(edit).toContain('if (confirmation[action] && !window.confirm(confirmation[action])) return;');
    expect(edit).toContain('if (lock.current || !content || dirty || loading) return;');
    expect(edit).toContain('idempotency_key: crypto.randomUUID()');
  });
});
