import type { AIConfig } from './aiContentApi';

export const VOLCENGINE_TEXT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
// User-selected model; availability and permissions depend on the API account.
export const VOLCENGINE_TEXT_MODEL = 'doubao-seed-2-2-turbo-261215';
export const VOLCENGINE_QUICK_START_URL = 'https://docs.volcengine.com/docs/ark/quick-start';
export const AI_CONFIG_COMPLETE_MESSAGE = '配置项已齐全（实际可用性以生成结果为准）';

/** Pure prefill only: no saving, secrets, network calls or other field changes. */
export function applyVolcengineTextPreset<T extends Pick<AIConfig, 'text_model' | 'text_base_url'>>(config: T): T {
  return { ...config, text_model: VOLCENGINE_TEXT_MODEL, text_base_url: VOLCENGINE_TEXT_BASE_URL };
}

/** Show server-reported gaps; a draft may only resolve its own non-secret fields. */
export function aiServiceConfigMissing(config: AIConfig, service: 'text' | 'image', draft = false): string[] {
  const fields = service === 'text'
    ? [['text_model', '文本模型'], ['text_base_url', '文本API地址']] as const
    : [['image_model', '图片模型'], ['image_base_url', '图片API地址']] as const;
  const reported = config[service === 'text' ? 'text_config_missing' : 'image_config_missing'];
  const missing = (reported || []).filter(item => !draft || !fields.some(([key, label]) => item === key || item === label));
  for (const [key, label] of fields) {
    if (!config[key]?.trim() && !missing.some(item => item === key || item === label)) missing.push(label);
  }
  // Older deployments may return only a boolean. Do not infer successful auth.
  if (!missing.length && !config[service === 'text' ? 'text_configured' : 'image_configured'] && reported === undefined) {
    missing.push(service === 'text' ? 'AI_TEXT_API_KEY及服务端配置状态（请保存后刷新确认）' : 'AI_IMAGE_API_KEY及服务端配置状态（请保存后刷新确认）');
  }
  return [...new Set(missing)];
}

/** Mirrors the existing server's root + endpoint construction, without a request. */
export function aiServiceEndpoint(baseURL: string, service: 'text' | 'image'): string {
  const input = baseURL.trim();
  let root = input.replace(/\/+$/, '');
  try {
    const url = new URL(input);
    if (url.protocol === 'https:' && url.hostname === 'ark.cn-beijing.volces.com' &&
        !url.username && !url.password && (!url.port || url.port === '443') &&
        !input.includes('?') && !input.includes('#') &&
        /^\/api\/v3\/(?:chat\/completions|images\/generations|responses)\/?$/.test(url.pathname)) {
      root = VOLCENGINE_TEXT_BASE_URL;
    }
  } catch { /* The server validates roots on save; this helper never calls an API. */ }
  return root ? `${root}${service === 'text' ? '/chat/completions' : '/images/generations'}` : '尚未填写服务根';
}
