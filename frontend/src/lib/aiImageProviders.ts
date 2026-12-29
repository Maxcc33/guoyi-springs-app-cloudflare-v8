import type { AIConfig } from './aiContentApi';

export type ImageAdapter = NonNullable<AIConfig['image_adapter']>;
export type ImageProviderConfig = Pick<AIConfig,
  'image_model' | 'image_base_url' | 'image_adapter' | 'image_size' |
  'image_quality' | 'image_format' | 'image_background' | 'image_watermark'>;

export const VOLCENGINE_IMAGE_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
// This model is user-specified, not a promise of availability for every account.
export const VOLCENGINE_IMAGE_MODEL = 'doubao-seedream-5-5-261028';
export const VOLCENGINE_IMAGE_SIZES = ['1K', '1.5K', '2K'] as const;
export const OPENAI_IMAGE_SIZES = ['auto', '1024x1024', '1536x1024', '1024x1536'] as const;

/** Pure prefill: retains text configuration, scheduling, facts and all other fields. */
export function applyVolcengineImagePreset<T extends ImageProviderConfig>(config: T): T {
  return {
    ...config,
    image_adapter: 'volcengine',
    image_base_url: VOLCENGINE_IMAGE_BASE_URL,
    image_model: VOLCENGINE_IMAGE_MODEL,
    image_size: '2K',
    image_format: 'jpeg',
    image_background: 'opaque',
    image_watermark: true,
  };
}

/** Adapter selection does not guess an account's model or change its API address. */
export function switchImageAdapter<T extends ImageProviderConfig>(config: T, adapter: ImageAdapter): T {
  const volcengine = adapter === 'volcengine';
  const sizes: readonly string[] = volcengine ? VOLCENGINE_IMAGE_SIZES : OPENAI_IMAGE_SIZES;
  const size = config.image_size && sizes.includes(config.image_size)
    ? config.image_size : volcengine ? '2K' : adapter === 'openai' ? '1536x1024' : 'auto';
  const format = volcengine && config.image_format === 'webp' ? 'jpeg' : config.image_format || (volcengine ? 'jpeg' : 'png');
  const background = config.image_background || (volcengine ? 'opaque' : 'auto');
  return {
    ...config,
    image_adapter: adapter,
    image_size: size,
    image_format: background === 'transparent' ? 'png' : format,
    image_background: background,
    ...(volcengine ? { image_watermark: config.image_watermark ?? true } : {}),
  };
}

export function setImageBackground<T extends ImageProviderConfig>(config: T, background: NonNullable<AIConfig['image_background']>): T {
  return { ...config, image_background: background, ...(background === 'transparent' ? { image_format: 'png' } : {}) };
}

export function setImageFormat<T extends ImageProviderConfig>(config: T, requested: NonNullable<AIConfig['image_format']>): T {
  const format = config.image_adapter === 'volcengine' && requested === 'webp' ? 'jpeg' : requested;
  return {
    ...config,
    image_format: format,
    // Any non-PNG output must stop claiming a transparent background.
    ...(format !== 'png' && config.image_background === 'transparent' ? { image_background: 'opaque' } : {}),
  };
}
