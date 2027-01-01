import { AIContentEnv, ContentRow, ContentError, assertEditable, assertVersion, changed, nowUTC, sanitizeError } from "./ai-content";
import { configuredService, generateImage, imageMime, publicBaseURL, publicHTTPS, readConfig, type ServiceConfig } from "./ai-content-ai";
import { assertActiveAIService } from "./ai-content-services";

type ImageSource = "chatgpt_manual" | "manual_upload" | "api";
type ImageRow = { id: number; content_id: number; url: string; r2_key: string | null; prompt: string };
type ImageMetadata = { schema: "guoyi-ai-image-v1"; source: ImageSource; prompt: string; model?: string; uploaded_by?: string };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const editableSQL = "status NOT IN ('published','archived') AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)";
const cancelSQL = "UPDATE ai_schedules SET status='cancelled',lease_token=NULL,lease_until=NULL,last_error='图片封面已变化' WHERE content_id=? AND status IN ('pending','running','retry') AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=?)";

export function imageMetadata(source: ImageSource, prompt: string, uploaded_by: string, model?: string): string {
  return JSON.stringify({ schema: "guoyi-ai-image-v1", source, prompt, ...(model ? { model } : {}), uploaded_by } satisfies ImageMetadata);
}
export function imageView<T extends { prompt?: unknown }>(row: T) {
  const original = typeof row.prompt === "string" ? row.prompt : "";
  try {
    const value = JSON.parse(original);
    if (value?.schema === "guoyi-ai-image-v1" && ["chatgpt_manual", "manual_upload", "api"].includes(value.source) && typeof value.prompt === "string")
      return { ...row, prompt: value.prompt, source: value.source as ImageSource, ...(typeof value.model === "string" ? { model: value.model } : {}), ...(typeof value.uploaded_by === "string" ? { uploaded_by: value.uploaded_by } : {}) };
  } catch { /* Old free-text prompts must remain intact. */ }
  return { ...row, prompt: original, source: "legacy" as const };
}

/** Only canonical public objects in this bucket are eligible; never fetch a URL. */
export async function verifyImageObject(env: AIContentEnv, value: unknown, suppliedKey?: unknown): Promise<{ url: string; key: string }> {
  if (typeof value !== "string" || value !== value.trim()) throw new ContentError("图片 URL 无效");
  const base = env.R2_PUBLIC_URL?.replace(/\/$/, "");
  if (!base || !env.R2) throw new ContentError("请先配置图片 R2", 503);
  const url = publicHTTPS(value);
  // Do not let URL normalization silently turn traversal into a valid object.
  if (url !== value || !url.startsWith(`${base}/cms/`)) throw new ContentError("仅可关联现有上传接口返回的本 R2 图片 URL/key");
  const key = suppliedKey === undefined || suppliedKey === null ? url.slice(base.length + 1) : suppliedKey;
  if (typeof key !== "string" || !key.startsWith("cms/") || key.length > 1024 ||
      key.split("/").some(part => !part || part === "." || part === "..") ||
      /[%\\?#\u0000-\u0020\u007f]/.test(key) || url !== `${base}/${key}`)
    throw new ContentError("R2 图片 key 无效，禁止路径遍历或私有源文件");
  const head = await env.R2.head(key);
  if (!head) throw new ContentError("R2 图片不存在");
  if (typeof head.size === "number" && (head.size === 0 || head.size > MAX_IMAGE_BYTES)) throw new ContentError("图片不能为空且不能超过 5MB");
  const object = await env.R2.get(key);
  if (!object) throw new ContentError("R2 图片不存在");
  // head bounds real R2 reads; check actual body size independently as well.
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new ContentError("图片不能为空且不能超过 5MB");
  if (!imageMime(bytes)) throw new ContentError("仅支持真实 PNG/JPEG/WebP 图片");
  return { url, key };
}

export async function attachImage(env: AIContentEnv, row: ContentRow, body: Record<string, unknown>, uploadedBy: string) {
  assertVersion(row, body.version);
  assertEditable(row);
  if (body.library_only !== undefined && typeof body.library_only !== "boolean") throw new ContentError("library_only 必须为布尔值");
  let existing: ImageRow | null = null;
  let metadata: string;
  let verified: { url: string; key: string };
  if (body.image_id !== undefined) {
    if (!Number.isSafeInteger(body.image_id) || Number(body.image_id) < 1) throw new ContentError("image_id 无效");
    if (["url", "key", "source", "prompt"].some(key => body[key] !== undefined)) throw new ContentError("选择已有图片时仅提交 image_id");
    existing = await env.DB.prepare("SELECT * FROM ai_images WHERE id=? AND content_id=?").bind(body.image_id, row.id).first<ImageRow>();
    if (!existing) throw new ContentError("图片不属于当前内容的图片库");
    verified = await verifyImageObject(env, existing.url, existing.r2_key);
    metadata = existing.prompt;
  } else {
    const source = body.source === undefined ? "manual_upload" : body.source;
    if (source !== "chatgpt_manual" && source !== "manual_upload") throw new ContentError("手工图片 source 无效");
    if ((body.source !== undefined && typeof body.prompt !== "string") ||
        (body.prompt !== undefined && (typeof body.prompt !== "string" || body.prompt.length > 4000)))
      throw new ContentError("图片 prompt 必须为不超过4000字符的文本");
    verified = await verifyImageObject(env, body.url, body.key);
    metadata = imageMetadata(source, typeof body.prompt === "string" ? body.prompt : "手动关联", uploadedBy);
    existing = await env.DB.prepare("SELECT * FROM ai_images WHERE content_id=? AND (r2_key=? OR url=?) ORDER BY id LIMIT 1").bind(row.id, verified.key, verified.url).first<ImageRow>();
  }
  const libraryOnly = body.library_only === true;
  const changeCover = !libraryOnly && row.image !== verified.url;
  const token = crypto.randomUUID(), time = nowUTC();
  const statements: D1PreparedStatement[] = [];
  if (changeCover) {
    statements.push(env.DB.prepare(`UPDATE ai_contents SET image=?,status='draft',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND operation_token IS ? AND status=? AND ${editableSQL}`)
      .bind(verified.url, token, time, row.id, row.version, row.operation_token, row.status));
    statements.push(env.DB.prepare(cancelSQL).bind(row.id, row.id, token));
    statements.push(env.DB.prepare("UPDATE ai_tasks SET status='cancelled',error='封面已编辑，旧输出不得覆盖新版本',completed_at=? WHERE content_id=? AND status='running' AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=?)").bind(time, row.id, row.id, token));
  } else {
    // A read and conditional insert in the same transaction, with no workflow mutation.
    statements.push(env.DB.prepare(`SELECT id FROM ai_contents WHERE id=? AND version=? AND operation_token IS ? AND status=? AND ${editableSQL}`)
      .bind(row.id, row.version, row.operation_token, row.status));
  }
  const guard = changeCover
    ? "c.id=? AND c.version=? AND c.operation_token=? AND c.status='draft'"
    : "c.id=? AND c.version=? AND c.operation_token IS ? AND c.status=? AND c.status NOT IN ('published','archived') AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=c.id AND n.published=1)";
  const guardArgs = changeCover ? [row.id, row.version + 1, token] : [row.id, row.version, row.operation_token, row.status];
  statements.push(env.DB.prepare(`INSERT INTO ai_images(content_id,url,r2_key,prompt) SELECT c.id,?,?,? FROM ai_contents c WHERE ${guard} AND NOT EXISTS(SELECT 1 FROM ai_images i WHERE i.content_id=c.id AND (i.r2_key=? OR i.url=?))`)
    .bind(verified.url, verified.key, metadata, ...guardArgs, verified.key, verified.url));
  const results = await env.DB.batch(statements);
  if (changeCover ? !changed(results[0]) : !results[0].results.length) throw new ContentError("版本或状态已变化，图片未关联", 409);
  const image = await env.DB.prepare("SELECT * FROM ai_images WHERE content_id=? AND (r2_key=? OR url=?) ORDER BY id LIMIT 1").bind(row.id, verified.key, verified.url).first<ImageRow>();
  return { success: true, image_id: image!.id, version: row.version + (changeCover ? 1 : 0), status: changeCover ? "draft" : row.status, library_only: libraryOnly, image: imageView(image!) };
}

export async function assertLibraryImage(env: AIContentEnv, contentId: number, url: string) {
  const image = await env.DB.prepare("SELECT * FROM ai_images WHERE content_id=? AND url=? ORDER BY id LIMIT 1").bind(contentId, url).first<ImageRow>();
  if (!image) throw new ContentError("修改封面前请先将图片加入当前内容图片库，再选择已有图片");
  await verifyImageObject(env, image.url, image.r2_key);
}

function scrubSnapshot(value: string, env: AIContentEnv): string {
  for (const secret of [env.AI_IMAGE_API_KEY, env.AI_TEXT_API_KEY, env.ADMIN_JWT_SECRET, env.CONTENT_SOURCE_ENCRYPTION_KEY])
    if (secret) value = value.split(secret).join("[redacted]");
  return value;
}
function imageRequestConfig(config: ServiceConfig) {
  // Keep the exact legacy key order/defaults for previously completed requests.
  // Seedream-specific flags must participate in the fingerprint, including false.
  return { image_model: config.image_model, image_base_url: config.image_base_url, image_adapter: config.image_adapter || "compatible", image_size: config.image_size || "auto", image_quality: config.image_quality || "auto", image_format: config.image_format || "png", ...(config.image_adapter === "volcengine" ? { image_background: config.image_background || "auto", image_watermark: config.image_watermark ?? true } : {}) };
}
type ImageTaskRow = { id: number; content_id: number; version: number; status: string; input_snapshot: string; output_snapshot: string; error: string | null };
const keyedTaskSQL = "SELECT * FROM ai_tasks WHERE type='image' AND json_valid(input_snapshot) AND json_extract(input_snapshot,'$.idempotency_key')=? ORDER BY id LIMIT 1";
async function replayImageTask(env: AIContentEnv, task: ImageTaskRow, fingerprint: string) {
  const snapshot = JSON.parse(task.input_snapshot);
  if (snapshot.request_fingerprint !== fingerprint) throw new ContentError("同一 idempotency_key 已用于不同图片请求，请使用新的键", 409);
  if (task.status === "completed") {
    let output: Record<string, unknown> = {};
    try { output = JSON.parse(task.output_snapshot); } catch {}
    return { success: true, task_id: task.id, version: task.version + 1, status: "draft", task_status: "completed", replayed: true, url: output.url, key: output.key, operationToken: snapshot.operation_token as string };
  }
  if (task.status === "running") return { success: true, task_id: task.id, version: task.version, status: "processing", task_status: "running", replayed: true, operationToken: snapshot.operation_token as string };
  throw new ContentError(`图片任务 ${task.id} 已失败、取消或结果未知；为避免重复计费，不会重发。请核查服务商结果后手工上传，或明确创建新图片并使用新的 idempotency_key`, 409);
}
async function cleanupGeneratedImage(env: AIContentEnv, image: { key: string; url: string } | null) {
  if (!image) return;
  // An ambiguous D1 acknowledgement must not delete an already committed cover/library object.
  const linked = await env.DB.prepare("SELECT 1 AS linked WHERE EXISTS(SELECT 1 FROM ai_images WHERE r2_key=? OR url=?) OR EXISTS(SELECT 1 FROM ai_contents WHERE image=?) OR EXISTS(SELECT 1 FROM news WHERE image=?)")
    .bind(image.key, image.url, image.url, image.url).first();
  if (!linked) await env.R2.delete(image.key);
}

/** D1 serializes the guarded insert + content CAS; only its winner can call the provider.
 * This prevents local duplicates, not external billing exactly-once after timeouts. */
export async function imageTask(env: AIContentEnv, row: ContentRow, body: Record<string, unknown>, uploadedBy: string) {
  const idempotencyKey = body.idempotency_key;
  if (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey))) throw new ContentError("idempotency_key 必须为 UUID 或8-128位字母数字_-文本");
  if (body.prompt !== undefined && typeof body.prompt !== "string") throw new ContentError("图片 prompt 必须为文本");
  const config = await readConfig(env);
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : row.image_prompt;
  const request = { prompt, content_id: row.id, version: body.version, image_config: imageRequestConfig(config) };
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(request)));
  const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  if (idempotencyKey !== undefined) {
    const previous = await env.DB.prepare(keyedTaskSQL).bind(idempotencyKey).first<ImageTaskRow>();
    if (previous) return replayImageTask(env, previous, fingerprint);
  }
  assertVersion(row, body.version);
  assertEditable(row);
  if (row.status === "processing") throw new ContentError("已有 AI 任务运行，请等待或编辑使其失效", 409);
  if (!prompt || prompt.length > 4000) throw new ContentError("图片 prompt 不能为空且不超过4000字符");
  // Reject a retired service before claiming the draft or invalidating human review/schedules.
  // Completed/running idempotent replays above remain available without a new provider call.
  assertActiveAIService(config, "image");
  const token = crypto.randomUUID(), time = nowUTC();
  const input = scrubSnapshot(JSON.stringify({ ...request, ...(idempotencyKey === undefined ? {} : { idempotency_key: idempotencyKey }), request_fingerprint: fingerprint, operation_token: token, uploaded_by: uploadedBy }), env);
  const noPrevious = idempotencyKey === undefined ? "" : " AND NOT EXISTS(SELECT 1 FROM ai_tasks t WHERE t.type='image' AND json_valid(t.input_snapshot) AND json_extract(t.input_snapshot,'$.idempotency_key')=?)";
  const claims = await env.DB.batch([
    env.DB.prepare(`INSERT INTO ai_tasks(content_id,type,status,model,version,input_snapshot) SELECT id,'image','running',?,version,? FROM ai_contents WHERE id=? AND version=? AND operation_token IS ? AND status NOT IN ('published','archived','processing') AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)${noPrevious}`)
      .bind(config.image_model, input, row.id, row.version, row.operation_token, ...(idempotencyKey === undefined ? [] : [idempotencyKey])),
    env.DB.prepare("UPDATE ai_contents SET status='processing',reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND operation_token IS ? AND status NOT IN ('published','archived','processing') AND EXISTS(SELECT 1 FROM ai_tasks t WHERE t.content_id=ai_contents.id AND t.status='running' AND json_valid(t.input_snapshot) AND json_extract(t.input_snapshot,'$.operation_token')=?)")
      .bind(token, time, row.id, row.version, row.operation_token, token),
    env.DB.prepare(cancelSQL).bind(row.id, row.id, token),
  ]);
  if (!changed(claims[0]) || !changed(claims[1])) {
    if (idempotencyKey !== undefined) {
      const previous = await env.DB.prepare(keyedTaskSQL).bind(idempotencyKey).first<ImageTaskRow>();
      if (previous) return replayImageTask(env, previous, fingerprint);
    }
    throw new ContentError("内容版本变化或已有任务运行", 409);
  }
  const taskId = claims[0].meta.last_row_id;
  let generated: { key: string; url: string } | null = null;
  try {
    configuredService(config, env, "image");
    if (!env.R2 || typeof env.R2.put !== "function" || !env.R2_PUBLIC_URL)
      throw new ContentError("未配置图片 R2 绑定或 R2_PUBLIC_URL；未调用图片服务", 503);
    let publicBase: string;
    try { publicBase = publicBaseURL(env.R2_PUBLIC_URL); }
    catch { throw new ContentError("图片 R2_PUBLIC_URL 须为有效公网 HTTPS 地址，不能包含密钥或查询参数；未调用图片服务", 503); }
    const result = await generateImage(env, config, prompt);
    const ext = result.mime === "image/jpeg" ? "jpg" : result.mime === "image/webp" ? "webp" : "png";
    const key = `cms/ai-content/${row.id}/${crypto.randomUUID()}.${ext}`;
    generated = { key, url: `${publicBase}/${key}` };
    await env.R2.put(key, result.bytes, { httpMetadata: { contentType: result.mime } });
    const done = nowUTC();
    const output = scrubSnapshot(JSON.stringify({ ...(result.output as object), ...generated }), env);
    const results = await env.DB.batch([
      env.DB.prepare("UPDATE ai_contents SET image=?,image_prompt=?,status='draft',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,updated_at=? WHERE id=? AND version=? AND operation_token=? AND status='processing' AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)")
        .bind(generated.url, prompt, done, row.id, row.version, token),
      env.DB.prepare("UPDATE ai_tasks SET output_snapshot=?,status=CASE WHEN EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=? AND c.version=? AND c.status='draft') THEN 'completed' ELSE 'cancelled' END,error=CASE WHEN EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=? AND c.version=? AND c.status='draft') THEN NULL ELSE '编辑或归档导致旧输出失效' END,completed_at=? WHERE id=?")
        .bind(output, row.id, token, row.version + 1, row.id, token, row.version + 1, done, taskId),
      env.DB.prepare("INSERT INTO ai_images(content_id,url,r2_key,prompt) SELECT id,?,?,? FROM ai_contents WHERE id=? AND operation_token=? AND version=? AND status='draft' AND NOT EXISTS(SELECT 1 FROM ai_images i WHERE i.content_id=ai_contents.id AND i.r2_key=?)")
        .bind(generated.url, generated.key, imageMetadata("api", prompt, uploadedBy, result.model), row.id, token, row.version + 1, generated.key),
    ]);
    if (!changed(results[0])) throw new ContentError("任务输出已过期，未覆盖新版本", 409);
    return { success: true, task_id: taskId, version: row.version + 1, status: "draft", operationToken: token, ...generated };
  } catch (error) {
    try { await cleanupGeneratedImage(env, generated); } catch (cleanupError) { console.error("ai-image-cleanup", sanitizeError(cleanupError, env)); }
    const message = sanitizeError(error, env);
    const evidence = scrubSnapshot(error instanceof ContentError ? error.outputSnapshot || "" : "", env);
    await env.DB.batch([
      env.DB.prepare("UPDATE ai_tasks SET status=CASE WHEN status='cancelled' THEN status ELSE 'failed' END,error=?,output_snapshot=CASE WHEN ?='' THEN output_snapshot ELSE ? END,completed_at=? WHERE id=?")
        .bind(message, evidence, evidence, nowUTC(), taskId),
      env.DB.prepare("UPDATE ai_contents SET status='failed',updated_at=? WHERE id=? AND version=? AND operation_token=? AND status='processing'").bind(nowUTC(), row.id, row.version, token),
      env.DB.prepare("INSERT INTO ai_publish_logs(content_id,status,message) VALUES(?,'ai_failed',?)").bind(row.id, message),
    ]);
    throw error;
  }
}
