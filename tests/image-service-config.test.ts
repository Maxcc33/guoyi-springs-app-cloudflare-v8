import { describe, expect, it } from 'vitest';
import { configView, configuredService, DEFAULT_SCHEDULE, ServiceConfig } from '../functions/_shared/ai-content-ai';

const empty: ServiceConfig = { text_model: '', text_base_url: '', image_model: '', image_base_url: '', schedule: DEFAULT_SCHEDULE };

describe('image service configuration diagnostics', () => {
  it('reports all missing settings without exposing any service credentials', () => {
    const env: any = { AI_TEXT_API_KEY: 'synthetic-text-secret', ADMIN_JWT_SECRET: 'synthetic-admin-secret' };
    const view = configView(empty, env);
    expect(view.image_config_missing).toEqual(['AI_IMAGE_API_KEY（Cloudflare服务端密钥）', '图片模型', '图片API地址']);
    expect(view.image_configured).toBe(false);
    expect(view.r2_configured).toBe(false);
    expect(JSON.stringify(view)).not.toContain(env.AI_TEXT_API_KEY);
    expect(JSON.stringify(view)).not.toContain(env.ADMIN_JWT_SECRET);
  });

  it.each(['image_model', 'image_base_url'] as const)('reports only the missing %s when the image key is present', key => {
    const config = { ...empty, image_model: 'synthetic-image-model', image_base_url: 'https://image.example.com/v1', [key]: '' };
    const env: any = { AI_IMAGE_API_KEY: 'synthetic-image-secret' };
    const view = configView(config, env);
    expect(view.image_config_missing).toEqual([key === 'image_model' ? '图片模型' : '图片API地址']);
    expect(() => configuredService(config, env, 'image')).toThrow(`AI 图片服务未配置：${view.image_config_missing[0]}`);
    expect(JSON.stringify(view)).not.toContain(env.AI_IMAGE_API_KEY);
  });

  it('accepts a fully configured image service while keeping its key server-only', () => {
    const config = { ...empty, image_model: 'synthetic-image-model', image_base_url: 'https://image.example.com/v1' };
    const env: any = { AI_IMAGE_API_KEY: 'synthetic-image-secret', R2: {}, R2_PUBLIC_URL: 'https://media.example.com' };
    const view = configView(config, env);
    expect(view.image_config_missing).toEqual([]);
    expect(view.image_configured).toBe(true);
    expect(view.r2_configured).toBe(true);
    expect(JSON.stringify(view)).not.toContain(env.AI_IMAGE_API_KEY);
    expect(configuredService(config, env, 'image')).toMatchObject({ key: env.AI_IMAGE_API_KEY, model: config.image_model, base: config.image_base_url });
  });
});
