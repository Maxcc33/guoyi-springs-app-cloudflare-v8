import { clearToken, getToken } from './adminApi';

const base = () => import.meta.env.VITE_API_BASE_URL || '';
const prefix = '/api/admin/ai-content';
export const AI_STATUSES = {
  imported: '已导入', processing: 'AI处理中', draft: '草稿', pending_review: '待审核',
  approved: '已审核', scheduled: '已排期', published: '已发布', failed: '失败', archived: '已归档',
} as const;
export type AIStatus = keyof typeof AI_STATUSES;
export const AI_CATEGORIES = [
  { zh: '技术文章', en: 'Technical Article' },
  { zh: '公司动态', en: 'Company News' },
  { zh: '客户案例', en: 'Customer Case' },
];
export interface AIContent {
  id: number; source_id: number; title_zh: string; title_en: string;
  category_zh: string; category_en: string; summary_zh: string; summary_en: string;
  content_zh: string; content_en: string; seo_title: string; seo_description: string;
  keywords: string | string[]; image: string; image_prompt: string;
  image_suggestions?: unknown; internal_links?: unknown; status: AIStatus;
  version: number; reviewed_version: number | null; reviewed_by?: string | number | null;
  news_id?: number | null; scheduled_at?: string | null; created_at: string; updated_at: string;
  warnings: string | string[] | null;
}
export interface AISource {
  id: number; filename: string; file_hash: string; raw_text: string; parsed_json?: unknown; created_at: string;
}
export interface AITask {
  id: number; type: string; status: string; model?: string; input_snapshot?: unknown;
  output_snapshot?: unknown; error?: string; created_at: string; completed_at?: string;
}
export interface AIReview {
  id: number; decision: string; note?: string; version: number; reviewer?: string; created_at: string;
}
export interface AISchedule {
  id: number; status: string; scheduled_at: string; attempts: number; last_error?: string; next_retry_at?: string;
}
export interface AILog {
  id: number; content_id: number; status: string; message: string; attempt?: number; created_at: string;
}
export interface AIImage {
  id: number; url: string; prompt?: string; created_at: string; key?: string; r2_key?: string;
  source?: 'chatgpt_manual' | 'manual_upload' | 'api' | 'legacy'; model?: string; uploaded_by?: string;
}
export interface AIDetail {
  content: AIContent; source: AISource | null; tasks: AITask[]; reviews: AIReview[];
  schedules: AISchedule[]; logs: AILog[]; images: AIImage[];
}
export interface AIFact { id: number; statement: string; confirmed?: boolean | number; created_at?: string }
export interface AIConfig {
  text_configured: boolean; image_configured: boolean; text_model: string; image_model: string;
  text_base_url: string; image_base_url: string;
  image_adapter?: 'compatible' | 'openai' | 'volcengine';
  image_size?: 'auto' | '1024x1024' | '1536x1024' | '1024x1536' | '1K' | '1.5K' | '2K';
  image_quality?: 'auto' | 'low' | 'medium' | 'high';
  image_format?: 'png' | 'jpeg' | 'webp';
  image_background?: 'auto' | 'opaque' | 'transparent';
  image_watermark?: boolean;
  text_config_missing?: string[];
  image_config_missing?: string[];
  source_configured?: boolean;
  r2_configured?: boolean;
  schedule: { weekdays: number[]; time: string; timezone: string; enabled: boolean };
}
export interface AIImportResult { success: boolean; duplicate?: boolean; id?: number; filename: string; warnings?: string | string[]; error?: string }
export type AIAction = 'process' | 'translate' | 'image' | 'attach_image' | 'submit_review' | 'approve' | 'reject' |
  'schedule' | 'cancel_schedule' | 'retry' | 'publish_now' | 'archive' | 'withdraw' | 'delete';
export interface AIListParams { q?: string; status?: string; category?: string; from?: string; to?: string; page?: number; limit?: number }
export interface AIActionResult { success: boolean; version?: number; status?: AIStatus; task_id?: number | null; translated?: boolean }

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败，请稍后重试';
}
function authExpired() {
  clearToken();
  window.location.href = '/admin/login';
}
function parseResponse(text: string, status: number, ok: boolean) {
  if (status === 401) { authExpired(); throw new Error('登录已过期，请重新登录'); }
  let data: Record<string, unknown>;
  try { data = text ? JSON.parse(text) : {}; }
  catch { throw new Error(`HTTP ${status}：服务未返回有效 JSON，请检查API地址或部署状态`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`HTTP ${status}：API返回格式无效`);
  if (!ok || data.success === false) {
    const reason = typeof data.error === 'string' ? data.error : typeof data.message === 'string' ? data.message : '请求失败';
    throw new Error(`HTTP ${status}：${reason}${status === 503 ? '（服务未配置或暂不可用；可继续编辑现有素材，具体配置见运营中心）' : ''}`);
  }
  return data;
}
async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${base()}${prefix}${path}`, { ...options, headers });
  return parseResponse(await response.text(), response.status, response.ok) as T;
}
export const aiContentApi = {
  list: (params: AIListParams = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => { if (value !== '' && value !== undefined) query.set(key, String(value)); });
    return request<{ list: AIContent[]; total: number; page: number; limit: number; stats: Partial<Record<AIStatus, number>> }>(`?${query}`);
  },
  get: (id: number) => request<AIDetail>(`/${id}`),
  update: (id: number, data: Partial<AIContent> & { version: number }) => request<{ success: boolean }>(`/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  action: (id: number, action: AIAction, version: number, extra: Record<string, unknown> = {}) =>
    request<AIActionResult>(`/${id}/action`, { method: 'POST', body: JSON.stringify({ ...extra, action, version }) }),
  facts: () => request<{ list: AIFact[] }>('/facts'),
  createFact: (statement: string) => request('/facts', { method: 'POST', body: JSON.stringify({ statement, confirmed: true }) }),
  updateFact: (id: number, statement: string) => request(`/facts/${id}`, { method: 'PUT', body: JSON.stringify({ statement, confirmed: true }) }),
  deleteFact: (id: number) => request(`/facts/${id}`, { method: 'DELETE' }),
  config: () => request<AIConfig>('/config'),
  // 白名单显式挑选，不传回配置状态、更不接受或保存任何密钥。
  saveConfig: (config: AIConfig) => request('/config', { method: 'PUT', body: JSON.stringify({
    text_model: config.text_model, image_model: config.image_model,
    text_base_url: config.text_base_url, image_base_url: config.image_base_url, schedule: config.schedule,
    ...(config.image_adapter !== undefined ? { image_adapter: config.image_adapter } : {}),
    ...(config.image_size !== undefined ? { image_size: config.image_size } : {}),
    ...(config.image_quality !== undefined ? { image_quality: config.image_quality } : {}),
    ...(config.image_format !== undefined ? { image_format: config.image_format } : {}),
    ...(config.image_background !== undefined ? { image_background: config.image_background } : {}),
    ...(config.image_watermark !== undefined ? { image_watermark: config.image_watermark } : {}),
  }) }),
  logs: () => request<{ list: AILog[] }>('/logs'),
  importFile: (file: File, onProgress: (percent: number) => void) => new Promise<AIImportResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${base()}${prefix}/import`);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.timeout = 180000;
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100)); };
    xhr.onload = () => {
      try {
        // 重复文件即使 success=false 也作为独立结果展示，而不是假定导入成功。
        let duplicate: AIImportResult | undefined;
        try { duplicate = JSON.parse(xhr.responseText); } catch { /* 由统一解析器提供错误 */ }
        if (xhr.status >= 200 && xhr.status < 300 && duplicate?.duplicate) { resolve(duplicate); return; }
        resolve(parseResponse(xhr.responseText, xhr.status, xhr.status >= 200 && xhr.status < 300) as unknown as AIImportResult);
      } catch (error) { reject(error); }
    };
    xhr.onerror = () => reject(new Error('网络连接失败，文件未确认导入'));
    xhr.ontimeout = () => reject(new Error('上传超时，结果未知；重新导入将由服务端检查重复'));
    const form = new FormData(); form.append('file', file); xhr.send(form);
  }),
  downloadSource: async (id: number, filename: string) => {
    const token = getToken();
    const response = await fetch(`${base()}${prefix}/sources/${id}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!response.ok) { parseResponse(await response.text(), response.status, false); return; }
    if ((response.headers.get('Content-Type') || '').includes('text/html')) throw new Error('下载返回网页而非原始文件，请检查API部署');
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename || 'source.docx';
    document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};

export function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(v => typeof v === 'string' ? v : JSON.stringify(v));
  if (!value) return [];
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return stringList(parsed); }
    catch { /* 原始文本直接显示 */ }
    return [value];
  }
  return [JSON.stringify(value)];
}
export function plainBody(value: unknown): string {
  if (!value) return '';
  if (Array.isArray(value)) return value.join('\n\n');
  if (typeof value !== 'string') return JSON.stringify(value);
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed.join('\n\n') : value; }
  catch { return value; }
}
export function missingEnglishFields(content: Pick<AIContent, 'title_en' | 'summary_en' | 'content_en'>): string[] {
  const fields = [['title_en', '英文标题'], ['summary_en', '英文摘要'], ['content_en', '英文正文']] as const;
  return fields.filter(([key]) => !plainBody(content[key]).trim()).map(([, label]) => label);
}
// SQLite无时区日期按UTC解释；排期显示与输入始终固定北京时间，不依赖浏览器时区。
function utcDate(value: string) { return new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`); }
export function beijingTime(value?: string | null): string {
  if (!value) return '—';
  const date = utcDate(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date);
}
export function beijingInputToUTC(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('请选择有效的北京时间');
  const date = new Date(`${value}:00+08:00`);
  if (Number.isNaN(date.getTime())) throw new Error('排期时间无效');
  if (new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 16) !== value) throw new Error('排期日期无效');
  if (date.getTime() <= Date.now()) throw new Error('排期时间必须晚于当前时间');
  return date.toISOString();
}
export function nextWeekSuggestions(now = new Date(), schedule: Pick<AIConfig['schedule'], 'weekdays' | 'time'> = { weekdays: [1, 3, 5], time: '09:00' }): string[] {
  const shifted = new Date(now.getTime() + 8 * 3600000);
  const day = shifted.getUTCDay();
  const monday = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() + (day === 0 ? 1 : 8 - day)));
  const offsets = [...new Set(schedule.weekdays.filter(weekday => Number.isInteger(weekday) && weekday >= 0 && weekday <= 6).map(weekday => (weekday + 6) % 7))].sort((a, b) => a - b);
  return offsets.map(offset => {
    const date = new Date(monday.getTime() + offset * 86400000);
    return `${date.toISOString().slice(0, 10)}T${schedule.time}`;
  });
}
