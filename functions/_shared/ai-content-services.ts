import { ContentError } from './ai-content';
import type { ServiceConfig } from './ai-content-ai';

/** A live-operation guard only: historical records and completed image replays stay readable. */
export function assertActiveAIService(config: ServiceConfig, type: 'text' | 'image') {
  let hostname = '';
  // A DNS root dot is an equivalent official hostname, not a different provider.
  try { hostname = new URL(config[`${type}_base_url`]).hostname.replace(/\.+$/, ''); } catch { /* Normal config validation handles invalid roots. */ }
  if (hostname === 'api.openai.com' || (type === 'image' && config.image_adapter === 'openai')) {
    throw new ContentError(`历史${type === 'text' ? '文字' : '图片'}服务已停用；请在运营配置填入火山预设并保存。未调用生成服务，仍可手工编辑和普通图片上传`, 503);
  }
}
