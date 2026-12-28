import { requireAdmin, corsHeaders, jsonResponse } from "./auth";
import {
  AIContentEnv,
  ContentRow,
  ContentError,
  nowUTC,
  changed,
  assertVersion,
  assertReviewed,
  assertCategory,
  assertEditable,
  normalizeEdits,
  utcSchedule,
  sanitizeError,
  CATEGORIES,
  missingEnglish,
  assertEnglish,
  paragraphsJSON,
} from "./ai-content";
import {
  parseDocx,
  fileHash,
  encryptSource,
  decryptSource,
  MAX_DOCX_BYTES,
} from "./ai-content-docx";
import {
  readConfig,
  configView,
  validateConfig,
  configuredService,
  generateText,
  generateImage,
  generateTranslation,
  publicHTTPS,
} from "./ai-content-ai";
import { publishSchedule } from "./ai-content-publisher";
type Admin = { id: number; username: string };
const actor = (a: Admin) => `${a.id}:${a.username}`;
async function getContent(env: AIContentEnv, id: number): Promise<ContentRow> {
  const row = await env.DB.prepare("SELECT * FROM ai_contents WHERE id=?")
    .bind(id)
    .first<ContentRow>();
  if (!row) throw new ContentError("素材不存在", 404);
  return row;
}
async function bodyJSON(request: Request): Promise<Record<string, unknown>> {
  try {
    const v = await request.json();
    if (!v || typeof v !== "object" || Array.isArray(v)) throw 0;
    return v as Record<string, unknown>;
  } catch {
    throw new ContentError("请求 JSON 无效");
  }
}
const cancelSQL =
  "UPDATE ai_schedules SET status='cancelled',lease_token=NULL,lease_until=NULL,last_error='内容编辑或人工取消' WHERE content_id=? AND status IN ('pending','running','retry') AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=?)";
async function edit(
  env: AIContentEnv,
  row: ContentRow,
  body: Record<string, unknown>,
) {
  assertVersion(row, body.version);
  assertEditable(row);
  const edits = normalizeEdits(body);
  for (const [zh, en] of [
    ["title_zh", "title_en"], ["summary_zh", "summary_en"], ["content_zh", "content_en"],
  ] as const) {
    const same = (a: string, b: string) => zh === "content_zh"
      ? paragraphsJSON(a) === paragraphsJSON(b)
      : a.trim() === b.trim();
    // Full-form submissions containing the old English are not an active new
    // translation. Explicitly changed English is retained for human review.
    if (zh in edits && !same(edits[zh], row[zh]) &&
        (!(en in edits) || same(edits[en], row[en]))) edits[en] = "";
  }
  if ("content_zh" in edits && paragraphsJSON(edits.content_zh) !== paragraphsJSON(row.content_zh) &&
      !(edits.summary_zh ?? row.summary_zh).trim() &&
      (!("summary_en" in edits) || edits.summary_en.trim() === row.summary_en.trim()))
    edits.summary_en = "";
  const keys = Object.keys(edits);
  if (!keys.length) throw new ContentError("没有可编辑字段");
  const token = crypto.randomUUID(),
    time = nowUTC();
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE ai_contents SET ${keys.map((k) => `${k}=?`).join(",")},status='draft',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND status NOT IN ('published','archived') AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)`,
    ).bind(...keys.map((k) => edits[k]), token, time, row.id, row.version),
    env.DB.prepare(cancelSQL).bind(row.id, row.id, token),
    env.DB.prepare(
      "UPDATE ai_tasks SET status='cancelled',error='内容已编辑，旧输出不得覆盖新版本',completed_at=? WHERE content_id=? AND status='running' AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=?)",
    ).bind(time, row.id, row.id, token),
  ]);
  if (!changed(results[0])) throw new ContentError("版本或状态已变化", 409);
}
async function archive(env: AIContentEnv, row: ContentRow, version: unknown) {
  assertVersion(row, version);
  assertEditable(row);
  const token = crypto.randomUUID();
  const r = await env.DB.batch([
    env.DB.prepare(
      "UPDATE ai_contents SET status='archived',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND status!='published' AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)",
    ).bind(token, nowUTC(), row.id, row.version),
    env.DB.prepare(cancelSQL).bind(row.id, row.id, token),
    env.DB.prepare(
      "UPDATE ai_tasks SET status='cancelled',error='素材已归档',completed_at=? WHERE content_id=? AND status='running' AND EXISTS(SELECT 1 FROM ai_contents WHERE id=? AND operation_token=?)",
    ).bind(nowUTC(), row.id, row.id, token),
  ]);
  if (!changed(r[0])) throw new ContentError("版本或状态已变化", 409);
}
async function deleteContent(
  env: AIContentEnv,
  row: ContentRow,
  body: Record<string, unknown>,
  admin: Admin,
) {
  assertVersion(row, body.version);
  if (body.acknowledge_delete !== true)
    throw new ContentError("删除必须确认 acknowledge_delete:true");
  if (row.status === "archived")
    throw new ContentError("内容已归档", 409);
  const token = crypto.randomUUID(), time = nowUTC();
  const result = await env.DB.batch([
    env.DB.prepare(
      "UPDATE ai_contents SET status='archived',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND status!='archived'",
    ).bind(token, time, row.id, row.version),
    env.DB.prepare(
      "UPDATE news SET published=0,updated_at=? WHERE ai_content_id=? AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.version=? AND c.status='archived' AND c.operation_token=?)",
    ).bind(time, row.id, row.id, row.version + 1, token),
    env.DB.prepare(
      "UPDATE ai_schedules SET status='cancelled',lease_token=NULL,lease_until=NULL,last_error='内容已删除',next_retry_at=NULL WHERE content_id=? AND status IN ('pending','running','retry') AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.version=? AND c.status='archived' AND c.operation_token=?)",
    ).bind(row.id, row.id, row.version + 1, token),
    env.DB.prepare(
      "UPDATE ai_tasks SET status='cancelled',error='内容已删除，旧输出不得覆盖新版本',completed_at=? WHERE content_id=? AND status='running' AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.version=? AND c.status='archived' AND c.operation_token=?)",
    ).bind(time, row.id, row.id, row.version + 1, token),
    env.DB.prepare(
      "INSERT INTO ai_publish_logs(content_id,status,message,created_at) SELECT id,'deleted',?,? FROM ai_contents WHERE id=? AND version=? AND status='archived' AND operation_token=?",
    ).bind(`管理员逻辑删除：${actor(admin)}；保留原始记录`, time, row.id, row.version + 1, token),
  ]);
  if (!changed(result[0])) throw new ContentError("版本或状态已变化", 409);
  return { success: true, deleted: true, archived: true, version: row.version + 1 };
}
async function imported(request: Request, env: AIContentEnv, admin: Admin) {
  const form = await request.formData(),
    files = form.getAll("file");
  if (files.length !== 1 || typeof files[0] === "string")
    throw new ContentError("每次请提交一个 DOCX 文件");
  const file = files[0] as File;
  if (file.size > MAX_DOCX_BYTES) throw new ContentError("DOCX 最大10MB", 413);
  const bytes = new Uint8Array(await file.arrayBuffer()),
    hash = await fileHash(bytes);
  const existing = await env.DB.prepare(
    "SELECT c.id FROM content_sources s JOIN ai_contents c ON c.source_id=s.id WHERE s.file_hash=?",
  )
    .bind(hash)
    .first<{ id: number }>();
  if (existing)
    return {
      success: true,
      duplicate: true,
      id: existing.id,
      filename: file.name,
      warnings: [],
    };
  const parsed = parseDocx(bytes, file.name),
    encrypted = await encryptSource(
      bytes,
      env.CONTENT_SOURCE_ENCRYPTION_KEY || "",
    );
  const key = `ai-content/sources/${hash}.enc`;
  await env.R2.put(key, encrypted, {
    httpMetadata: {
      contentType: "application/octet-stream",
      cacheControl: "private, no-store",
    },
    customMetadata: { format: "aes-256-gcm-v1" },
  });
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT OR IGNORE INTO content_sources(filename,file_hash,r2_key,raw_text,parsed_json,imported_by) VALUES(?,?,?,?,?,?)",
      ).bind(
        file.name,
        hash,
        key,
        parsed.raw_text,
        JSON.stringify(parsed),
        actor(admin),
      ),
      env.DB.prepare(
        `INSERT INTO ai_contents(source_id,${Object.keys(parsed.fields).join(",")},warnings) SELECT s.id,${Object.keys(
          parsed.fields,
        )
          .map(() => "?")
          .join(
            ",",
          )},? FROM content_sources s WHERE s.file_hash=? AND NOT EXISTS(SELECT 1 FROM ai_contents c WHERE c.source_id=s.id)`,
      ).bind(
        ...Object.values(parsed.fields),
        JSON.stringify(parsed.warnings),
        hash,
      ),
    ]);
  } catch (e) {
    throw new ContentError(`导入数据库保存失败：${sanitizeError(e, env)}`, 500);
  }
  const content = await env.DB.prepare(
    "SELECT c.id FROM ai_contents c JOIN content_sources s ON c.source_id=s.id WHERE s.file_hash=?",
  )
    .bind(hash)
    .first<{ id: number }>();
  return {
    success: true,
    id: content?.id,
    filename: file.name,
    warnings: parsed.warnings,
  };
}
async function list(request: Request, env: AIContentEnv) {
  const params = new URL(request.url).searchParams,
    page = Math.max(1, Number.parseInt(params.get("page") || "1") || 1),
    limit = Math.min(
      100,
      Math.max(1, Number.parseInt(params.get("limit") || "20") || 20),
    );
  const conditions: string[] = [],
    args: (string | number)[] = [];
  const q = params.get("q");
  if (q) {
    conditions.push(
      "(title_zh LIKE ? OR title_en LIKE ? OR content_zh LIKE ?)",
    );
    args.push(...Array(3).fill(`%${q}%`));
  }
  for (const [query, column] of [
    ["status", "status"],
    ["category", "category_zh"],
  ] as const) {
    const v = params.get(query);
    if (v) {
      conditions.push(`${column}=?`);
      args.push(v);
    }
  }
  for (const [key, op] of [
    ["from", ">="],
    ["to", "<="],
  ] as const) {
    const v = params.get(key);
    if (v) {
      const d = new Date(v);
      if (!Number.isFinite(d.getTime())) throw new ContentError("日期筛选无效");
      conditions.push(`created_at${op}?`);
      args.push(d.toISOString());
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const [rows, total, stats] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM ai_contents ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`,
    )
      .bind(...args, limit, (page - 1) * limit)
      .all(),
    env.DB.prepare(`SELECT COUNT(*) AS total FROM ai_contents ${where}`)
      .bind(...args)
      .first<{ total: number }>(),
    env.DB.prepare(
      "SELECT status,COUNT(*) AS count FROM ai_contents GROUP BY status",
    ).all<{ status: string; count: number }>(),
  ]);
  return {
    list: rows.results,
    total: total?.total || 0,
    page,
    limit,
    stats: Object.fromEntries(stats.results.map((s) => [s.status, s.count])),
  };
}
async function detail(env: AIContentEnv, id: number) {
  const content = await getContent(env, id);
  const [source, tasks, reviews, schedules, logs, images] = await Promise.all([
    content.source_id
      ? env.DB.prepare(
          "SELECT id,filename,file_hash,raw_text,parsed_json,created_at FROM content_sources WHERE id=?",
        )
          .bind(content.source_id)
          .first()
      : null,
    ...[
      "ai_tasks",
      "ai_reviews",
      "ai_schedules",
      "ai_publish_logs",
      "ai_images",
    ].map((t) =>
      env.DB.prepare(`SELECT * FROM ${t} WHERE content_id=? ORDER BY id DESC`)
        .bind(id)
        .all(),
    ),
  ]);
  return {
    content,
    source,
    tasks: (tasks as D1Result).results,
    reviews: (reviews as D1Result).results,
    schedules: (schedules as D1Result).results,
    logs: (logs as D1Result).results,
    images: (images as D1Result).results,
  };
}
async function schedule(
  env: AIContentEnv,
  row: ContentRow,
  at: string,
  admin: Admin,
) {
  assertReviewed(row);
  const token = crypto.randomUUID();
  const r = await env.DB.batch([
    env.DB.prepare(
      "UPDATE ai_contents SET status='scheduled',scheduled_at=?,operation_token=?,updated_at=? WHERE id=? AND version=? AND reviewed_version=version AND reviewed_by IS NOT NULL AND reviewed_by!='' AND status IN ('approved','scheduled') AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)",
    ).bind(at, token, nowUTC(), row.id, row.version),
    env.DB.prepare(cancelSQL).bind(row.id, row.id, token),
    env.DB.prepare(
      "INSERT INTO ai_schedules(content_id,version,status,scheduled_at) SELECT id,version,'pending',? FROM ai_contents WHERE id=? AND operation_token=? AND status='scheduled' AND reviewed_version=version",
    ).bind(at, row.id, token),
    env.DB.prepare(
      "INSERT INTO ai_publish_logs(content_id,status,message) SELECT id,'scheduled',? FROM ai_contents WHERE id=? AND operation_token=?",
    ).bind(`人工排期：${actor(admin)}`, row.id, token),
  ]);
  if (!changed(r[0])) throw new ContentError("审核或版本已变化", 409);
  const result = await env.DB.prepare(
    "SELECT id FROM ai_schedules WHERE content_id=? AND status='pending' ORDER BY id DESC LIMIT 1",
  )
    .bind(row.id)
    .first<{ id: number }>();
  return result!.id;
}
async function aiTask(
  env: AIContentEnv,
  row: ContentRow,
  type: "process" | "image" | "translate",
  body: Record<string, unknown>,
  admin: Admin,
) {
  assertEditable(row);
  if (row.status === "processing")
    throw new ContentError("已有 AI 任务运行，请等待或编辑使其失效", 409);
  if (type === "translate" && body.mode !== undefined && body.mode !== "all" && body.mode !== "missing")
    throw new ContentError("翻译 mode 仅允许 all 或 missing");
  if (type === "translate" && (!row.title_zh.trim() || !row.content_zh.trim()))
    throw new ContentError("翻译需要非空中文标题与正文");
  const mode = body.mode === "missing" ? "missing" : "all";
  const needed = missingEnglish(row);
  if (type === "translate" && mode === "missing" && !needed.length)
    return { success: true, task_id: null, version: row.version, status: row.status, operationToken: row.operation_token };
  const config = await readConfig(env),
    token = crypto.randomUUID();
  const source = type === "process" && row.source_id
    ? await env.DB.prepare(
        "SELECT raw_text,parsed_json FROM content_sources WHERE id=?",
      )
        .bind(row.source_id)
        .first()
    : null;
  const facts = type === "process" ? await env.DB.prepare(
    "SELECT id,statement FROM ai_facts WHERE confirmed=1 ORDER BY id",
  ).all() : { results: [] };
  const prompt =
    typeof body.prompt === "string" ? body.prompt.trim() : row.image_prompt;
  const input =
    type === "image"
      ? { prompt, content_id: row.id, version: row.version }
      : type === "translate"
        ? { title_zh: row.title_zh, summary_zh: row.summary_zh, content_zh: row.content_zh, content_id: row.id, version: row.version, mode }
        : { source, content: row, facts: facts.results };
  const model = type === "image" ? config.image_model : config.text_model;
  const task = await env.DB.prepare(
    "INSERT INTO ai_tasks(content_id,type,status,model,version,input_snapshot) VALUES(?,?,'running',?,?,?)",
  )
    .bind(row.id, type, model, row.version, JSON.stringify(input))
    .run();
  const taskId = task.meta.last_row_id;
  let started = false;
  try {
    configuredService(config, env, type === "image" ? "image" : "text");
    if (type === "image" && (!prompt || prompt.length > 4000))
      throw new ContentError("图片 prompt 不能为空且不超过4000字符");
    if (type === "image" && !env.R2_PUBLIC_URL)
      throw new ContentError("未配置图片 R2_PUBLIC_URL", 503);
    const r = await env.DB.batch([
      env.DB.prepare(
        "UPDATE ai_contents SET status='processing',reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND operation_token IS ? AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1) AND status NOT IN ('published','archived','processing')",
      ).bind(token, nowUTC(), row.id, row.version, row.operation_token),
      env.DB.prepare(cancelSQL).bind(row.id, row.id, token),
    ]);
    if (!changed(r[0]))
      throw new ContentError("内容版本变化或已有任务运行", 409);
    started = true;
    let output: string,
      fields: Record<string, string>,
      imageInfo: { url: string; key: string; prompt: string } | null = null;
    if (type === "process") {
      const result = await generateText(
        env,
        config,
        input as { source: unknown; content: ContentRow; facts: unknown },
      );
      output = result.raw;
      fields = result.fields;
    } else if (type === "translate") {
      const result = await generateTranslation(env, config, {
        title_zh: row.title_zh, summary_zh: row.summary_zh, content_zh: row.content_zh,
      });
      output = result.raw;
      fields = mode === "missing"
        ? Object.fromEntries(needed.map((field) => [field, result.fields[field]]))
        : result.fields;
      if (CATEGORIES[row.category_zh]) fields.category_en = CATEGORIES[row.category_zh];
    } else {
      const result = await generateImage(env, config, prompt),
        ext =
          result.mime === "image/jpeg"
            ? "jpg"
            : result.mime === "image/webp"
              ? "webp"
              : "png";
      const key = `cms/ai-content/${row.id}/${crypto.randomUUID()}.${ext}`;
      await env.R2.put(key, result.bytes, {
        httpMetadata: { contentType: result.mime },
      });
      const url = `${env.R2_PUBLIC_URL.replace(/\/$/, "")}/${key}`;
      imageInfo = { url, key, prompt };
      fields = { image: url, image_prompt: prompt };
      output = JSON.stringify({ ...(result.output as object), url, key });
    }
    const keys = Object.keys(fields),
      done = nowUTC();
    const statements = [
      env.DB.prepare(
        `UPDATE ai_contents SET ${keys.map((k) => `${k}=?`).join(",")},status='draft',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,updated_at=? WHERE id=? AND version=? AND operation_token=? AND status='processing'`,
      ).bind(...keys.map((k) => fields[k]), done, row.id, row.version, token),
      env.DB.prepare(
        "UPDATE ai_tasks SET output_snapshot=?,status=CASE WHEN EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=? AND c.version=? AND c.status='draft') THEN 'completed' ELSE 'cancelled' END,error=CASE WHEN EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.operation_token=? AND c.version=?) THEN NULL ELSE '编辑或归档导致旧输出失效' END,completed_at=? WHERE id=?",
      ).bind(
        output,
        row.id,
        token,
        row.version + 1,
        row.id,
        token,
        row.version + 1,
        done,
        taskId,
      ),
    ];
    if (imageInfo)
      statements.push(
        env.DB.prepare(
          "INSERT INTO ai_images(content_id,url,r2_key,prompt) SELECT id,?,?,? FROM ai_contents WHERE id=? AND operation_token=? AND version=? AND status='draft'",
        ).bind(
          imageInfo.url,
          imageInfo.key,
          imageInfo.prompt,
          row.id,
          token,
          row.version + 1,
        ),
      );
    const result = await env.DB.batch(statements);
    if (!changed(result[0])) {
      if (imageInfo) await env.R2.delete(imageInfo.key);
      throw new ContentError("任务输出已过期，未覆盖新版本", 409);
    }
    return { success: true, task_id: taskId, version: row.version + 1, status: "draft", operationToken: token };
  } catch (error) {
    const message = sanitizeError(error, env);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE ai_tasks SET status=CASE WHEN status='cancelled' THEN status ELSE 'failed' END,error=?,output_snapshot=CASE WHEN ?='' THEN output_snapshot ELSE ? END,completed_at=? WHERE id=?",
      ).bind(
        message,
        error instanceof ContentError ? error.outputSnapshot || "" : "",
        error instanceof ContentError ? error.outputSnapshot || "" : "",
        nowUTC(),
        taskId,
      ),
      env.DB.prepare(
        "UPDATE ai_contents SET status='failed',updated_at=? WHERE id=? AND version=? AND operation_token=? AND status='processing'",
      ).bind(nowUTC(), row.id, row.version, started ? token : "never"),
      env.DB.prepare(
        "INSERT INTO ai_publish_logs(content_id,status,message) VALUES(?,'ai_failed',?)",
      ).bind(row.id, message),
    ]);
    throw error;
  }
}
async function action(
  env: AIContentEnv,
  row: ContentRow,
  body: Record<string, unknown>,
  admin: Admin,
) {
  assertVersion(row, body.version);
  const name = body.action;
  if (name === "delete") return deleteContent(env, row, body, admin);
  if (name === "withdraw") {
    if (row.status !== "published" || row.news_id === null)
      throw new ContentError("仅已发布文章可以撤回", 409);
    const token = crypto.randomUUID(),
      time = nowUTC();
    const result = await env.DB.batch([
      env.DB.prepare(
        "UPDATE news SET published=0,updated_at=? WHERE id=? AND ai_content_id=? AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=? AND c.version=? AND c.status='published' AND c.news_id=news.id)",
      ).bind(time, row.news_id, row.id, row.id, row.version),
      env.DB.prepare(
        "UPDATE ai_contents SET status='draft',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND status='published' AND EXISTS(SELECT 1 FROM news n WHERE n.id=ai_contents.news_id AND n.ai_content_id=ai_contents.id AND n.published=0)",
      ).bind(token, time, row.id, row.version),
      env.DB.prepare(
        "INSERT INTO ai_publish_logs(content_id,status,message) SELECT id,'withdrawn',? FROM ai_contents WHERE id=? AND operation_token=?",
      ).bind(`管理员撤回：${actor(admin)}`, row.id, token),
    ]);
    if (!changed(result[1]))
      throw new ContentError("发布状态或版本变化，未撤回", 409);
    return { success: true };
  }
  if (name === "archive") {
    await archive(env, row, body.version);
    return { success: true };
  }
  if (name === "process" || name === "image" || name === "translate") {
    const { operationToken: _, ...result } = await aiTask(env, row, name, body, admin);
    return result;
  }
  if (name === "attach_image") {
    assertEditable(row);
    if (typeof body.url !== "string")
      throw new ContentError("图片 URL 不能为空");
    const url = publicHTTPS(body.url);
    const key = typeof body.key === "string" ? body.key : null;
    const publicBase = env.R2_PUBLIC_URL?.replace(/\/$/, "");
    if (
      !publicBase ||
      !url.startsWith(`${publicBase}/cms/`) ||
      (key &&
        (key.startsWith("ai-content/sources/") ||
          url !== `${publicBase}/${key}`))
    )
      throw new ContentError(
        "请先使用现有 /api/admin/upload 上传图片，再关联返回的 URL/key",
      );
    if (key && !(await env.R2.head(key)))
      throw new ContentError("R2 图片不存在");
    const token = crypto.randomUUID();
    const r = await env.DB.batch([
      env.DB.prepare(
        "UPDATE ai_contents SET image=?,status='draft',version=version+1,reviewed_version=NULL,reviewed_by=NULL,reviewed_at=NULL,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND status NOT IN ('published','archived') AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)",
      ).bind(url, token, nowUTC(), row.id, row.version),
      env.DB.prepare(cancelSQL).bind(row.id, row.id, token),
      env.DB.prepare(
        "INSERT INTO ai_images(content_id,url,r2_key,prompt) SELECT id,?,?,'手动关联' FROM ai_contents WHERE id=? AND operation_token=?",
      ).bind(url, key, row.id, token),
    ]);
    if (!changed(r[0])) throw new ContentError("版本变化", 409);
    return { success: true };
  }
  if (name === "submit_review" || name === "approve" || name === "reject") {
    assertEditable(row);
    if (
      name === "submit_review" &&
      !["imported", "draft", "failed"].includes(row.status)
    )
      throw new ContentError("当前状态不能提交审核", 409);
    if (name !== "submit_review" && row.status !== "pending_review")
      throw new ContentError("必须先提交人工审核", 409);
    assertCategory(row);
    if (!row.title_zh.trim() || !row.content_zh.trim())
      throw new ContentError("标题与正文不能为空");
    let translationTaskId: number | null = null;
    if (name === "submit_review" && missingEnglish(row).length) {
      const translated = await aiTask(env, row, "translate", { mode: "missing" }, admin);
      translationTaskId = translated.task_id;
      const fresh = await getContent(env, row.id);
      if (fresh.version !== translated.version || fresh.operation_token !== translated.operationToken || fresh.status !== "draft")
        throw new ContentError("翻译后内容已变化，请刷新并重新提交审核", 409);
      row = fresh;
    }
    if (name !== "reject") assertEnglish(row);
    if (name === "approve" && body.acknowledge_warnings !== true)
      throw new ContentError(
        "审核必须确认 warnings（acknowledge_warnings:true）",
      );
    const note = typeof body.note === "string" ? body.note.slice(0, 4000) : "";
    if (name === "reject" && !note.trim())
      throw new ContentError("退回需填写原因");
    const token = crypto.randomUUID(),
      status =
        name === "approve"
          ? "approved"
          : name === "reject"
            ? "draft"
            : "pending_review",
      time = nowUTC();
    const statements = [
      env.DB.prepare(
        "UPDATE ai_contents SET status=?,reviewed_version=?,reviewed_by=?,reviewed_at=?,operation_token=?,updated_at=? WHERE id=? AND version=? AND status=? AND operation_token IS ? AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)",
      ).bind(
        status,
        name === "approve" ? row.version : null,
        name === "approve" ? actor(admin) : null,
        name === "approve" ? time : null,
        token,
        time,
        row.id,
        row.version,
        row.status,
        row.operation_token,
      ),
    ];
    if (name !== "submit_review")
      statements.push(
        env.DB.prepare(
          "INSERT INTO ai_reviews(content_id,decision,note,version,reviewer,created_at) SELECT id,?,?,version,?,? FROM ai_contents WHERE id=? AND operation_token=?",
        ).bind(name, note, actor(admin), time, row.id, token),
      );
    const result = await env.DB.batch(statements);
    if (!changed(result[0])) throw new ContentError("审核版本变化", 409);
    return { success: true, version: row.version, status, ...(translationTaskId === null ? {} : { task_id: translationTaskId, translated: true }) };
  }
  if (name === "schedule" || name === "publish_now") {
    const id = await schedule(
      env,
      row,
      name === "publish_now" ? nowUTC() : utcSchedule(body.scheduled_at),
      admin,
    );
    if (name === "publish_now") {
      const r = await publishSchedule(env, id);
      if (!r.published)
        throw new ContentError("发布未完成，已记录日志；请查看排期状态", 409);
    }
    return { success: true, schedule_id: id };
  }
  if (name === "cancel_schedule") {
    if (!["scheduled", "failed"].includes(row.status))
      throw new ContentError("没有可取消排期", 409);
    const token = crypto.randomUUID();
    const result = await env.DB.batch([
      env.DB.prepare(
        "UPDATE ai_contents SET status=CASE WHEN reviewed_version=version AND reviewed_by IS NOT NULL THEN 'approved' ELSE 'draft' END,scheduled_at=NULL,operation_token=?,updated_at=? WHERE id=? AND version=? AND status IN ('scheduled','failed') AND NOT EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=ai_contents.id AND n.published=1)",
      ).bind(token, nowUTC(), row.id, row.version),
      env.DB.prepare(cancelSQL).bind(row.id, row.id, token),
      env.DB.prepare(
        "INSERT INTO ai_publish_logs(content_id,status,message) SELECT id,'cancelled',? FROM ai_contents WHERE id=? AND operation_token=?",
      ).bind(`管理员取消排期：${actor(admin)}`, row.id, token),
    ]);
    if (!changed(result[0]))
      throw new ContentError("排期已执行或版本变化", 409);
    return { success: true };
  }
  if (name === "retry") {
    if (row.status !== "failed")
      throw new ContentError("仅失败任务可以重试", 409);
    const failed = await env.DB.prepare(
      "SELECT id FROM ai_schedules WHERE content_id=? AND version=? AND status='failed' ORDER BY id DESC LIMIT 1",
    )
      .bind(row.id, row.version)
      .first();
    if (failed && row.reviewed_version === row.version && row.reviewed_by) {
      const r = await env.DB.prepare(
        "UPDATE ai_contents SET status='approved',updated_at=? WHERE id=? AND version=? AND status='failed' AND reviewed_version=version AND reviewed_by IS NOT NULL",
      )
        .bind(nowUTC(), row.id, row.version)
        .run();
      if (!changed(r)) throw new ContentError("版本变化", 409);
      const fresh = await getContent(env, row.id),
        id = await schedule(env, fresh, nowUTC(), admin);
      return { success: true, schedule_id: id };
    }
    const last = await env.DB.prepare(
      "SELECT type,input_snapshot FROM ai_tasks WHERE content_id=? ORDER BY id DESC LIMIT 1",
    )
      .bind(row.id)
      .first<{ type: string; input_snapshot: string }>();
    let retryMode = "all";
    if (last?.type === "translate") {
      try { retryMode = JSON.parse(last.input_snapshot).mode === "missing" ? "missing" : "all"; } catch {}
    }
    const { operationToken: _, ...result } = await aiTask(
      env,
      row,
      last?.type === "translate" ? "translate" : last?.type === "image" ? "image" : "process",
      last?.type === "translate" ? { ...body, mode: retryMode } : body,
      admin,
    );
    return result;
  }
  throw new ContentError("未知 action");
}
export async function handleAIContent(
  request: Request,
  env: AIContentEnv,
): Promise<Response> {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  const admin = await requireAdmin(request, env);
  if (!admin) return jsonResponse({ error: "未授权" }, 401, request);
  const path = new URL(request.url).pathname
      .replace(/^\/api\/admin\/ai-content\/?/, "")
      .replace(/\/$/, ""),
    method = request.method;
  try {
    let data: unknown;
    if (!path && method === "GET") data = await list(request, env);
    else if (path === "import" && method === "POST")
      data = await imported(request, env, admin);
    else if (path === "config" && method === "GET")
      data = configView(await readConfig(env), env);
    else if (path === "config" && method === "PUT") {
      const config = validateConfig(
        await bodyJSON(request),
        await readConfig(env),
      );
      await env.DB.prepare(
        "UPDATE ai_config SET config_json=?,updated_at=? WHERE id=1",
      )
        .bind(JSON.stringify(config), nowUTC())
        .run();
      data = { success: true, ...configView(config, env) };
    } else if (path === "facts" && method === "GET")
      data = {
        list: (
          await env.DB.prepare(
            "SELECT * FROM ai_facts WHERE confirmed=1 ORDER BY id DESC",
          ).all()
        ).results,
      };
    else if (
      (path === "facts" || /^facts\/\d+$/.test(path)) &&
      ["POST", "PUT", "DELETE"].includes(method)
    ) {
      const id = Number(path.split("/")[1]);
      if (method === "DELETE") {
        const r = await env.DB.prepare(
          "UPDATE ai_facts SET confirmed=0,updated_at=?,confirmed_by=? WHERE id=?",
        )
          .bind(nowUTC(), actor(admin), id)
          .run();
        if (!changed(r)) throw new ContentError("事实不存在", 404);
        data = { success: true };
      } else {
        const body = await bodyJSON(request);
        if (
          body.confirmed !== true ||
          typeof body.statement !== "string" ||
          !body.statement.trim() ||
          body.statement.length > 5000
        )
          throw new ContentError("statement 不能为空且 confirmed 必须为 true");
        const r =
          method === "POST"
            ? await env.DB.prepare(
                "INSERT INTO ai_facts(statement,confirmed,confirmed_by) VALUES(?,1,?)",
              )
                .bind(body.statement.trim(), actor(admin))
                .run()
            : await env.DB.prepare(
                "UPDATE ai_facts SET statement=?,confirmed=1,confirmed_by=?,updated_at=? WHERE id=?",
              )
                .bind(body.statement.trim(), actor(admin), nowUTC(), id)
                .run();
        if (method === "PUT" && !changed(r))
          throw new ContentError("事实不存在", 404);
        data = {
          success: true,
          id: method === "POST" ? r.meta.last_row_id : id,
        };
      }
    } else if (path === "logs" && method === "GET")
      data = {
        list: (
          await env.DB.prepare(
            "SELECT * FROM ai_publish_logs ORDER BY id DESC LIMIT 500",
          ).all()
        ).results,
      };
    else if (/^sources\/\d+$/.test(path) && method === "GET") {
      const source = await env.DB.prepare(
        "SELECT filename,r2_key FROM content_sources WHERE id=?",
      )
        .bind(Number(path.split("/")[1]))
        .first<{ filename: string; r2_key: string }>();
      if (!source) throw new ContentError("源文件不存在", 404);
      const object = await env.R2.get(source.r2_key);
      if (!object) throw new ContentError("R2 源文件不存在", 404);
      const bytes = await decryptSource(
        new Uint8Array(await object.arrayBuffer()),
        env.CONTENT_SOURCE_ENCRYPTION_KEY || "",
      );
      return new Response(bytes, {
        headers: {
          ...corsHeaders(request),
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "Content-Disposition": `attachment; filename="source.docx"; filename*=UTF-8''${encodeURIComponent(source.filename)}`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } else if (/^\d+(?:\/action)?$/.test(path)) {
      const id = Number(path.split("/")[0]);
      if (!Number.isSafeInteger(id) || id < 1)
        throw new ContentError("ID 无效");
      if (path.endsWith("/action") && method === "POST")
        data = await action(
          env,
          await getContent(env, id),
          await bodyJSON(request),
          admin,
        );
      else if (!path.includes("/") && method === "GET")
        data = await detail(env, id);
      else if (!path.includes("/") && method === "PUT") {
        await edit(env, await getContent(env, id), await bodyJSON(request));
        data = { success: true };
      } else if (!path.includes("/") && method === "DELETE") {
        const body = await bodyJSON(request);
        await archive(env, await getContent(env, id), body.version);
        data = { success: true };
      } else throw new ContentError("方法不支持", 405);
    } else throw new ContentError("接口不存在", 404);
    return jsonResponse(data, 200, request);
  } catch (error) {
    console.error("ai-content", sanitizeError(error, env));
    return jsonResponse(
      { error: sanitizeError(error, env) },
      error instanceof ContentError ? error.status : 500,
      request,
    );
  }
}
