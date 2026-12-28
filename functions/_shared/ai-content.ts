import type { AdminEnv } from "./auth";
export interface AIContentEnv extends AdminEnv {
  AI_TEXT_API_KEY?: string;
  AI_IMAGE_API_KEY?: string;
  AI_TEXT_BASE_URL?: string;
  AI_IMAGE_BASE_URL?: string;
  AI_TEXT_MODEL?: string;
  AI_IMAGE_MODEL?: string;
  CONTENT_SOURCE_ENCRYPTION_KEY?: string;
}
export interface ContentRow {
  id: number;
  source_id: number | null;
  title_zh: string;
  title_en: string;
  category_zh: string;
  category_en: string;
  summary_zh: string;
  summary_en: string;
  content_zh: string;
  content_en: string;
  seo_title: string;
  seo_description: string;
  keywords: string;
  image: string;
  image_prompt: string;
  image_suggestions: string;
  internal_links: string;
  warnings: string;
  status: string;
  version: number;
  reviewed_version: number | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  news_id: number | null;
  scheduled_at: string | null;
  operation_token: string | null;
  created_at: string;
  updated_at: string;
}
export class ContentError extends Error {
  constructor(
    message: string,
    public status = 400,
    public outputSnapshot?: string,
  ) {
    super(message);
  }
}
export const CATEGORIES: Record<string, string> = {
  技术文章: "Technical Article",
  公司动态: "Company News",
  客户案例: "Customer Case",
};
export const ENGLISH_FIELDS = ["title_en", "summary_en", "content_en"] as const;
export type EnglishField = (typeof ENGLISH_FIELDS)[number];
export function missingEnglish(row: Partial<Record<EnglishField, unknown>>): EnglishField[] {
  return ENGLISH_FIELDS.filter((field) => {
    const value = row[field];
    if (typeof value !== "string" || !value.trim()) return true;
    if (field === "content_en") {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed))
          return !parsed.every((paragraph) => typeof paragraph === "string") ||
            !parsed.some((paragraph) => paragraph.trim());
      } catch { /* Pure text is the normal editable body format. */ }
    }
    return false;
  });
}
export function assertEnglish(row: Partial<Record<EnglishField, unknown>>) {
  if (missingEnglish(row).length)
    throw new ContentError("英文标题、摘要与正文不能为空；请补齐并人工核对英语后重新审核", 409);
}
export function assertCategory(row: Pick<ContentRow, "category_zh">) {
  if (!CATEGORIES[row.category_zh])
    throw new ContentError("请选择技术文章、公司动态或客户案例分类", 409);
}
export const nowUTC = () => new Date().toISOString();
export const EDIT_FIELDS = [
  "title_zh",
  "title_en",
  "category_zh",
  "category_en",
  "summary_zh",
  "summary_en",
  "content_zh",
  "content_en",
  "seo_title",
  "seo_description",
  "keywords",
  "image",
  "image_prompt",
  "image_suggestions",
  "internal_links",
  "warnings",
] as const;
const JSON_FIELDS = new Set([
  "keywords",
  "image_suggestions",
  "internal_links",
  "warnings",
]);
export function jsonList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const v = JSON.parse(value);
      if (Array.isArray(v)) return v;
    } catch {}
  }
  throw new ContentError("字段必须为 JSON 数组");
}
export function normalizeEdits(
  body: Record<string, unknown>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const field of EDIT_FIELDS) {
    if (!(field in body)) continue;
    if (JSON_FIELDS.has(field))
      result[field] = JSON.stringify(jsonList(body[field]));
    else {
      if (typeof body[field] !== "string")
        throw new ContentError(`${field} 必须为文本`);
      if ((body[field] as string).length > 200000)
        throw new ContentError(`${field} 过长`);
      result[field] = (body[field] as string).trim();
    }
  }
  if ("title_zh" in result && !result.title_zh)
    throw new ContentError("中文标题不能为空");
  if ("category_zh" in result) {
    if (result.category_zh && !CATEGORIES[result.category_zh])
      throw new ContentError("分类仅允许技术文章、公司动态、客户案例");
    result.category_en = CATEGORIES[result.category_zh] || "";
  } else if ("category_en" in result) delete result.category_en;
  return result;
}
export function assertVersion(row: ContentRow, version: unknown) {
  if (!Number.isInteger(version) || version !== row.version)
    throw new ContentError("版本已变化，请刷新后重试", 409);
}
export function assertReviewed(row: ContentRow) {
  assertCategory(row);
  if (
    row.reviewed_version !== row.version ||
    !row.reviewed_by ||
    !["approved", "scheduled"].includes(row.status)
  )
    throw new ContentError("必须人工审核当前版本后才能发布或排期", 409);
  if (!row.title_zh.trim() || !row.content_zh.trim())
    throw new ContentError("标题与正文不能为空", 409);
  assertEnglish(row);
}
export function assertEditable(row: ContentRow) {
  if (row.status === "published")
    throw new ContentError("已发布文章需先撤回，不能编辑或归档", 409);
  if (row.status === "archived")
    throw new ContentError("已归档素材不可编辑", 409);
}
export function paragraphsJSON(text: string): string {
  try {
    const a = JSON.parse(text);
    if (Array.isArray(a) && a.every((v) => typeof v === "string"))
      return JSON.stringify(a);
  } catch {}
  return JSON.stringify(
    text
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
export function utcSchedule(value: unknown, allowPast = false): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
  )
    throw new ContentError("scheduled_at 必须为 UTC ISO 时间（以 Z 结尾）");
  const date = new Date(value);
  if (
    !Number.isFinite(date.getTime()) ||
    (!allowPast && date.getTime() <= Date.now())
  )
    throw new ContentError("排期必须在未来");
  return date.toISOString();
}
export function changed(result: D1Result): boolean {
  return (result.meta.changes || 0) > 0;
}
export async function isAIManagedNews(
  db: D1Database,
  newsId: number,
): Promise<boolean> {
  return !!(await db
    .prepare("SELECT id FROM news WHERE id=? AND ai_content_id IS NOT NULL")
    .bind(newsId)
    .first());
}
export function sanitizeError(error: unknown, env?: AIContentEnv): string {
  let message = error instanceof Error ? error.message : "操作失败";
  for (const secret of [
    env?.AI_TEXT_API_KEY,
    env?.AI_IMAGE_API_KEY,
    env?.ADMIN_JWT_SECRET,
    env?.CONTENT_SOURCE_ENCRYPTION_KEY,
  ])
    if (secret) message = message.split(secret).join("[redacted]");
  return message.slice(0, 2000);
}
