import { afterEach, describe, expect, it, vi } from "vitest";
import { createToken } from "../functions/_shared/auth";
import { handleAIContent } from "../functions/_shared/ai-content-api";
import { publishSchedule } from "../functions/_shared/ai-content-publisher";
import * as newsList from "../functions/api/cms/news";
import * as newsDetail from "../functions/api/cms/news/[id]";
import { SQLiteD1, fakeR2 } from "./helpers/sqlite-d1";

const origin = "https://guoyisprings.com";

function context(db: SQLiteD1, r2 = fakeR2()) {
  const env: any = {
    DB: db.asD1(), R2: r2, ADMIN_JWT_SECRET: "news-actions-test-secret",
    CONTENT_SOURCE_ENCRYPTION_KEY: "ab".repeat(32), R2_PUBLIC_URL: "https://media.example.com",
  };
  return { env, r2 };
}

async function setup(status = "published", withNews = true) {
  const db = new SQLiteD1(); db.migrate();
  const { env, r2 } = context(db);
  db.sqlite.prepare("UPDATE admins SET username='test-admin' WHERE id=1").run();
  const token = await createToken({ id: 1, username: "test-admin" }, env.ADMIN_JWT_SECRET);
  db.sqlite.prepare("INSERT INTO content_sources(filename,file_hash,r2_key,raw_text,parsed_json,imported_by) VALUES(?,?,?,?,?,?)")
    .run("source.docx", `hash-${status}`, `ai-content/sources/${status}.enc`, "original", "{}", "1:test-admin");
  const sourceId = Number(db.sqlite.prepare("SELECT last_insert_rowid() AS id").get().id);
  db.sqlite.prepare("INSERT INTO ai_contents(source_id,title_zh,title_en,summary_zh,summary_en,content_zh,content_en,category_zh,category_en,status,version,operation_token) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(sourceId, "测试新闻", "Test news", "摘要", "Summary", "正文", "Body", "技术文章", "Technical Article", status, 1, "old-operation-token");
  const contentId = Number(db.sqlite.prepare("SELECT last_insert_rowid() AS id").get().id);
  let newsId: number | null = null;
  if (withNews) {
    db.sqlite.prepare("INSERT INTO news(title_zh,title_en,category_zh,category_en,summary_zh,summary_en,content_zh,content_en,image,published,ai_content_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .run("测试新闻", "Test news", "技术文章", "Technical Article", "摘要", "Summary", "正文", "Body", "https://media.example.com/old.png", status === "published" ? 1 : 0, contentId);
    newsId = Number(db.sqlite.prepare("SELECT last_insert_rowid() AS id").get().id);
    db.sqlite.prepare("UPDATE ai_contents SET news_id=? WHERE id=?").run(newsId, contentId);
  }
  db.sqlite.prepare("INSERT INTO ai_images(content_id,url,r2_key,prompt) VALUES(?,?,?,?)").run(contentId, "https://media.example.com/old.png", "cms/old.png", "old");
  r2.objects.set("ai-content/sources/" + status + ".enc", new Uint8Array([1, 2, 3]));
  return { db, env, r2, token, contentId, newsId };
}

async function action(env: any, token: string | undefined, id: number, body: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return handleAIContent(new Request(`${origin}/api/admin/ai-content/${id}/action`, {
    method: "POST", headers, body: JSON.stringify(body),
  }), env);
}

async function list(env: any, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return newsList.onRequestGet({ env, request: new Request(`${origin}/api/cms/news?limit=100`, { headers }) } as never);
}

describe("news management logical deletion", () => {
  afterEach(() => vi.restoreAllMocks());
  it("archives published content atomically, hides both lists, and preserves history/materials", async () => {
    const x = await setup();
    const response = await action(x.env, x.token, x.contentId, { action: "delete", version: 1, acknowledge_delete: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, deleted: true, archived: true, version: 2 });
    expect(x.db.sqlite.prepare("SELECT status,version,reviewed_version,scheduled_at,operation_token FROM ai_contents WHERE id=?").get(x.contentId)).toMatchObject({ status: "archived", version: 2, reviewed_version: null, scheduled_at: null });
    expect(x.db.sqlite.prepare("SELECT published FROM news WHERE id=?").get(x.newsId)).toEqual({ published: 0 });
    expect(x.db.sqlite.prepare("SELECT COUNT(*) AS n FROM content_sources WHERE id=1").get()).toEqual({ n: 1 });
    expect(x.db.sqlite.prepare("SELECT COUNT(*) AS n FROM ai_images WHERE content_id=?").get(x.contentId)).toEqual({ n: 1 });
    expect(x.r2.objects.has("ai-content/sources/published.enc")).toBe(true);
    expect(x.db.sqlite.prepare("SELECT status,message FROM ai_publish_logs WHERE content_id=? ORDER BY id DESC LIMIT 1").get(x.contentId)).toMatchObject({ status: "deleted" });
    expect((await (await list(x.env)).json()).list.some((n: any) => n.ai_content_id === x.contentId)).toBe(false);
    expect((await (await list(x.env, x.token)).json()).list.some((n: any) => n.ai_content_id === x.contentId)).toBe(false);
  });

  it("cancels pending, running and retry schedules and running AI tasks", async () => {
    for (const scheduleStatus of ["pending", "running", "retry"]) {
      const x = await setup("draft", false);
      x.db.sqlite.prepare("INSERT INTO ai_schedules(content_id,version,status,scheduled_at) VALUES(?,?,?,datetime('now'))").run(x.contentId, 1, scheduleStatus);
      x.db.sqlite.prepare("INSERT INTO ai_tasks(content_id,type,status,version,input_snapshot) VALUES(?,?,?,?,?)").run(x.contentId, "process", "running", 1, "{}");
      const response = await action(x.env, x.token, x.contentId, { action: "delete", version: 1, acknowledge_delete: true });
      expect(response.status).toBe(200);
      expect(x.db.sqlite.prepare("SELECT status FROM ai_schedules WHERE content_id=?").get(x.contentId)).toMatchObject({ status: "cancelled" });
      expect(x.db.sqlite.prepare("SELECT status FROM ai_tasks WHERE content_id=?").get(x.contentId)).toMatchObject({ status: "cancelled" });
    }
  });

  it("rejects missing confirmation, unauthenticated and stale requests without mutation", async () => {
    const x = await setup("draft", false);
    for (const [token, body, code] of [[x.token, { action: "delete", version: 1 }, 400], [undefined, { action: "delete", version: 1, acknowledge_delete: true }, 401], [x.token, { action: "delete", version: 99, acknowledge_delete: true }, 409] ] as const) {
      expect((await action(x.env, token, x.contentId, body)).status).toBe(code);
      expect(x.db.sqlite.prepare("SELECT status,version FROM ai_contents WHERE id=?").get(x.contentId)).toMatchObject({ status: "draft", version: 1 });
    }
  });

  it("rolls back all changes if the D1 batch fails", async () => {
    const x = await setup(); x.db.failNextBatch = true;
    expect((await action(x.env, x.token, x.contentId, { action: "delete", version: 1, acknowledge_delete: true })).status).toBe(500);
    expect(x.db.sqlite.prepare("SELECT status,version FROM ai_contents WHERE id=?").get(x.contentId)).toMatchObject({ status: "published", version: 1 });
    expect(x.db.sqlite.prepare("SELECT published FROM news WHERE id=?").get(x.newsId)).toEqual({ published: 1 });
  });

  it("does not let a late AI result revive deleted content", async () => {
    const x = await setup("draft");
    Object.assign(x.env, { AI_TEXT_API_KEY: "synthetic-text-secret", AI_TEXT_MODEL: "synthetic-model", AI_TEXT_BASE_URL: "https://ai.example.com/v1" });
    let release!: (response: Response) => void;
    const waiting = new Promise<Response>(resolve => { release = resolve; });
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(() => waiting);
    const running = action(x.env, x.token, x.contentId, { action: "process", version: 1 });
    await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
    expect((await action(x.env, x.token, x.contentId, { action: "delete", version: 1, acknowledge_delete: true })).status).toBe(200);
    release(Response.json({ choices: [{ message: { content: JSON.stringify({ title_zh: "不应保存的旧AI标题", content_zh: "旧AI正文", title_en: "Stale AI title", summary_en: "Stale summary", content_en: "Stale body" }) } }] }));
    expect((await running).status).toBe(409);
    expect(x.db.sqlite.prepare("SELECT status,version,title_zh FROM ai_contents WHERE id=?").get(x.contentId)).toMatchObject({ status: "archived", version: 2, title_zh: "测试新闻" });
    expect(x.db.sqlite.prepare("SELECT status FROM ai_tasks WHERE content_id=?").get(x.contentId)).toMatchObject({ status: "cancelled" });
    expect(x.db.sqlite.prepare("SELECT published FROM news WHERE id=?").get(x.newsId)).toEqual({ published: 0 });
  });

  it("does not let an already claimed publisher restore deleted news", async () => {
    const x = await setup("scheduled");
    x.db.sqlite.prepare("UPDATE ai_contents SET reviewed_version=1,reviewed_by='test-admin' WHERE id=?").run(x.contentId);
    x.db.sqlite.prepare("INSERT INTO ai_schedules(content_id,version,status,scheduled_at) VALUES(?,1,'pending','2020-01-01T00:00:00.000Z')").run(x.contentId);
    const scheduleId = Number(x.db.sqlite.prepare("SELECT last_insert_rowid() AS id").get().id);
    let entered!: () => void, release!: () => void;
    const paused = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    const originalBatch = x.db.batch.bind(x.db);
    vi.spyOn(x.db, "batch").mockImplementationOnce(async statements => { entered(); await resume; return originalBatch(statements); });
    const running = publishSchedule(x.env, scheduleId, "2030-01-01T01:00:00.000Z");
    await paused;
    try {
      expect((await action(x.env, x.token, x.contentId, { action: "delete", version: 1, acknowledge_delete: true })).status).toBe(200);
      release();
      expect(await running).toEqual({ published: false, claimed: true });
      expect(x.db.sqlite.prepare("SELECT status,version FROM ai_contents WHERE id=?").get(x.contentId)).toMatchObject({ status: "archived", version: 2 });
      expect(x.db.sqlite.prepare("SELECT status FROM ai_schedules WHERE id=?").get(scheduleId)).toMatchObject({ status: "cancelled" });
      expect(x.db.sqlite.prepare("SELECT published FROM news WHERE id=?").get(x.newsId)).toEqual({ published: 0 });
      expect(x.db.sqlite.prepare("SELECT COUNT(*) AS n FROM news WHERE ai_content_id=?").get(x.contentId)).toEqual({ n: 1 });
    } finally { release(); await running; }
  });

  it("does not delete a newer edit committed after the version check", async () => {
    const x = await setup();
    const originalBatch = x.db.batch.bind(x.db);
    vi.spyOn(x.db, "batch").mockImplementationOnce(async statements => {
      x.db.sqlite.prepare("UPDATE ai_contents SET version=2,title_zh='较新版本',operation_token='newer-token' WHERE id=?").run(x.contentId);
      return originalBatch(statements);
    });
    expect((await action(x.env, x.token, x.contentId, { action: "delete", version: 1, acknowledge_delete: true })).status).toBe(409);
    expect(x.db.sqlite.prepare("SELECT status,version,title_zh FROM ai_contents WHERE id=?").get(x.contentId)).toMatchObject({ status: "published", version: 2, title_zh: "较新版本" });
    expect(x.db.sqlite.prepare("SELECT published FROM news WHERE id=?").get(x.newsId)).toEqual({ published: 1 });
    expect(x.db.sqlite.prepare("SELECT COUNT(*) AS n FROM ai_publish_logs WHERE status='deleted'").get()).toEqual({ n: 0 });
  });

  it("hides archived legacy rows from public detail access on both domains but preserves admin history", async () => {
    const x = await setup("archived");
    x.db.sqlite.prepare("UPDATE news SET published=1 WHERE id=?").run(x.newsId);
    for (const domain of ["https://guoyisprings.com", "https://guoyisprings.cn"]) {
      expect((await newsDetail.onRequestGet({ env: x.env, request: new Request(`${origin}/api/cms/news/${x.newsId}`, { headers: { Origin: domain } }), params: { id: String(x.newsId) } } as never)).status).toBe(404);
      const publicList = await (await list(x.env)).json();
      expect(publicList.list.some((item: any) => item.ai_content_id === x.contentId)).toBe(false);
      expect(publicList.total).toBe(publicList.list.length);
    }
    expect((await newsDetail.onRequestGet({ env: x.env, request: new Request(`${origin}/api/cms/news/${x.newsId}`, { headers: { Authorization: `Bearer ${x.token}` } }), params: { id: String(x.newsId) } } as never)).status).toBe(200);
  });

  it("does not hide or alter ordinary legacy news", async () => {
    const x = await setup("draft", false);
    x.db.sqlite.prepare("INSERT INTO news(title_zh,published) VALUES(?,?)").run("普通旧新闻", 1);
    const result = await (await list(x.env)).json();
    expect(result.list.some((n: any) => n.title_zh === "普通旧新闻")).toBe(true);
  });
});
