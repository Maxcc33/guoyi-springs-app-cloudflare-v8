import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { createToken } from "../functions/_shared/auth";
import { handleAIContent } from "../functions/_shared/ai-content-api";
import {
  parseDocx,
  encryptSource,
  decryptSource,
  fileHash,
} from "../functions/_shared/ai-content-docx";
import {
  assertReviewed,
  paragraphsJSON,
  utcSchedule,
} from "../functions/_shared/ai-content";
import {
  validateConfig,
  DEFAULT_SCHEDULE,
  imageMime,
  publicHTTPS,
  publicBaseURL,
} from "../functions/_shared/ai-content-ai";
import {
  publishSchedule,
  runPublisher,
  retryAt,
} from "../functions/_shared/ai-content-publisher";
import publisherWorker from "../workers/ai-content-publisher/src/index";
// Real SQLite SQL and transactions, no production DB or live AI.
export class LocalD1 {
  sqlite = new DatabaseSync(":memory:");
  failNewsInsert = 0;
  beforeBatch: (() => void) | null = null;
  constructor() {
    for (const f of ["0001_cms_tables.sql", "0002_ai_content_operations.sql"])
      this.sqlite.exec(
        readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"),
      );
  }
  prepare(sql: string) {
    const self = this;
    let args: unknown[] = [];
    const stmt = {
      bind(...values: unknown[]) {
        args = values;
        return stmt;
      },
      async first(column?: string) {
        const row = self.sqlite.prepare(sql).get(...(args as never[])) || null;
        return column && row ? (row as Record<string, unknown>)[column] : row;
      },
      async all() {
        return {
          success: true,
          results: self.sqlite.prepare(sql).all(...(args as never[])),
          meta: {},
        };
      },
      async run() {
        if (sql.includes("INSERT INTO news") && self.failNewsInsert-- > 0)
          throw new Error("synthetic DB insert failure");
        const result = self.sqlite.prepare(sql).run(...(args as never[]));
        return {
          success: true,
          results: [],
          meta: {
            changes: Number(result.changes),
            last_row_id: Number(result.lastInsertRowid),
          },
        };
      },
    };
    return stmt;
  }
  async batch(statements: { run: () => Promise<unknown> }[]) {
    if (this.beforeBatch) {
      const f = this.beforeBatch;
      this.beforeBatch = null;
      f();
    }
    this.sqlite.exec("BEGIN");
    try {
      const r = [];
      for (const stmt of statements) r.push(await stmt.run());
      this.sqlite.exec("COMMIT");
      return r;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
}
export class MemoryR2 {
  objects = new Map<string, Uint8Array>();
  async put(key: string, value: Uint8Array) {
    this.objects.set(key, new Uint8Array(value));
  }
  async get(key: string) {
    const bytes = this.objects.get(key);
    return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null;
  }
  async head(key: string) {
    return this.objects.has(key) ? {} : null;
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}
const xml = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>合成测试：弹簧资料</w:t></w:r></w:p><w:p><w:r><w:t>这是仅用于测试的原文，不是企业事实。</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>材料</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>测试材料</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
export const syntheticDocx = () =>
  zipSync({
    "word/document.xml": strToU8(xml),
    "[Content_Types].xml": strToU8("<Types/>"),
  }, { mtime: new Date("2020-01-01T00:00:00Z") });
let db: LocalD1, r2: MemoryR2, env: any, token: string;
beforeEach(async () => {
  db = new LocalD1();
  db.sqlite
    .prepare("UPDATE ai_config SET config_json=? WHERE id=1")
    .run(JSON.stringify({ schedule: { enabled: true } }));
  db.sqlite.prepare("UPDATE admins SET username='test-admin' WHERE id=1").run();
  r2 = new MemoryR2();
  env = {
    DB: db,
    R2: r2,
    ADMIN_JWT_SECRET: "synthetic-jwt-test-key-only",
    CONTENT_SOURCE_ENCRYPTION_KEY: "ab".repeat(32),
    R2_PUBLIC_URL: "https://media.example.com",
  };
  token = await createToken(
    { id: 1, username: "test-admin" },
    env.ADMIN_JWT_SECRET,
  );
  vi.restoreAllMocks();
});
async function api(path = "", method = "GET", body?: unknown) {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  return handleAIContent(
    new Request(`https://guoyisprings.com/api/admin/ai-content${path}`, {
      method,
      headers,
      body: payload,
    }),
    env,
  );
}
async function imported() {
  const form = new FormData();
  form.append(
    "file",
    new File([syntheticDocx()], "synthetic.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  const response = await api("/import", "POST", form);
  expect(response.status).toBe(200);
  return ((await response.json()) as any).id as number;
}
async function approved() {
  const id = await imported();
  db.sqlite
    .prepare(
      "UPDATE ai_contents SET category_zh='技术文章',category_en='Technical Article',title_en='Synthetic spring article',summary_en='Synthetic summary for software testing only.',content_en='Synthetic content for software testing only.' WHERE id=?",
    )
    .run(id);
  expect(
    (
      await api(`/${id}/action`, "POST", {
        action: "submit_review",
        version: 1,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await api(`/${id}/action`, "POST", {
        action: "approve",
        version: 1,
        acknowledge_warnings: true,
        note: "合成审核",
      })
    ).status,
  ).toBe(200);
  return id;
}
async function scheduled() {
  const id = await approved();
  const result = await api(`/${id}/action`, "POST", {
    action: "schedule",
    version: 1,
    scheduled_at: new Date(Date.now() + 3600000).toISOString(),
  });
  expect(result.status).toBe(200);
  const scheduleId = ((await result.json()) as any).schedule_id;
  db.sqlite
    .prepare("UPDATE ai_schedules SET scheduled_at=? WHERE id=?")
    .run("2020-01-01T00:00:00.000Z", scheduleId);
  return { id, scheduleId };
}
describe("real DOCX and private source", () => {
  it("extracts paragraphs and table cells, without inventing known fields", () => {
    const p = parseDocx(syntheticDocx(), "synthetic.docx");
    expect(p.title).toContain("合成测试");
    expect(p.tables).toEqual([[["材料", "测试材料"]]]);
    expect(p.raw_text).toContain("材料\t测试材料");
    expect(p.warnings.length).toBeGreaterThan(1);
  });
  it("rejects fake ZIP/non-docx and entity expansion", () => {
    expect(() => parseDocx(strToU8("fake"), "fake.docx")).toThrow();
    expect(() => parseDocx(syntheticDocx(), "fake.doc")).toThrow();
    expect(() =>
      parseDocx(
        zipSync({
          "word/document.xml": strToU8(
            '<!DOCTYPE a [<!ENTITY x "bad">]>' + xml,
          ),
        }),
        "entity.docx",
      ),
    ).toThrow("外部实体");
  });
  it("requires a durable 32-byte key and encrypts with random nonce", async () => {
    const bytes = syntheticDocx();
    await expect(encryptSource(bytes, "")).rejects.toThrow(
      "CONTENT_SOURCE_ENCRYPTION_KEY",
    );
    await expect(encryptSource(bytes, "bad")).rejects.toThrow();
    const a = await encryptSource(bytes, env.CONTENT_SOURCE_ENCRYPTION_KEY),
      b = await encryptSource(bytes, env.CONTENT_SOURCE_ENCRYPTION_KEY);
    expect(a).not.toEqual(b);
    expect(
      new Uint8Array(await decryptSource(a, env.CONTENT_SOURCE_ENCRYPTION_KEY)),
    ).toEqual(bytes);
    expect(await fileHash(bytes)).toHaveLength(64);
  });
  it("imports, deduplicates, preserves source, encrypts R2, protects download", async () => {
    const id = await imported();
    expect(await imported()).toBe(id);
    expect(r2.objects.size).toBe(1);
    expect([...r2.objects.values()][0][0]).toBe(1);
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.source.raw_text).toContain("合成测试");
    expect(JSON.parse(detail.source.parsed_json).tables).toHaveLength(1);
    expect(detail.content.title_en).toBe("");
    expect(detail.source.r2_key).toBeUndefined();
    const download = await api(`/sources/${detail.source.id}`);
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(
      syntheticDocx(),
    );
    const denied = await handleAIContent(
      new Request(
        `https://example.com/api/admin/ai-content/sources/${detail.source.id}`,
      ),
      env,
    );
    expect(denied.status).toBe(401);
  });
  it("without encryption configuration never puts plaintext", async () => {
    delete env.CONTENT_SOURCE_ENCRYPTION_KEY;
    const form = new FormData();
    form.append("file", new File([syntheticDocx()], "synthetic.docx"));
    expect((await api("/import", "POST", form)).status).toBe(503);
    expect(r2.objects.size).toBe(0);
  });
});
describe("API review and operations", () => {
  it("rejects unauthenticated methods and returns OPTIONS CORS", async () => {
    expect(
      (
        await handleAIContent(
          new Request("https://x/api/admin/ai-content"),
          env,
        )
      ).status,
    ).toBe(401);
    const res = await handleAIContent(
      new Request("https://x/api/admin/ai-content", { method: "OPTIONS" }),
      env,
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Headers")).toContain(
      "Authorization",
    );
  });
  it("never publishes unreviewed data or without warning acknowledgement", async () => {
    const id = await imported();
    db.sqlite
      .prepare("UPDATE ai_contents SET category_zh='技术文章',title_en='Synthetic article',summary_en='Synthetic summary',content_en='Synthetic content' WHERE id=?")
      .run(id);
    expect(
      (
        await api(`/${id}/action`, "POST", {
          action: "publish_now",
          version: 1,
        })
      ).status,
    ).toBe(409);
    await api(`/${id}/action`, "POST", { action: "submit_review", version: 1 });
    expect(
      (await api(`/${id}/action`, "POST", { action: "approve", version: 1 }))
        .status,
    ).toBe(400);
    expect(
      (
        await api(`/${id}/action`, "POST", {
          action: "approve",
          version: 1,
          acknowledge_warnings: true,
        })
      ).status,
    ).toBe(200);
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.reviews[0].reviewer).toContain("test-admin");
    expect(detail.content.reviewed_version).toBe(1);
  });
  it("editing invalidates approval and cancels schedules, stale version fails", async () => {
    const { id, scheduleId } = await scheduled();
    expect(
      (await api(`/${id}`, "PUT", { version: 1, title_zh: "新的合成标题" }))
        .status,
    ).toBe(200);
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.content.version).toBe(2);
    expect(detail.content.reviewed_version).toBeNull();
    expect(detail.content.status).toBe("draft");
    expect(detail.schedules[0].status).toBe("cancelled");
    expect(
      (await api(`/${id}`, "PUT", { version: 1, title_zh: "旧覆盖" })).status,
    ).toBe(409);
    expect((await publishSchedule(env, scheduleId)).claimed).toBe(false);
  });
  it("returns missing AI config 503 and durable task error, no fetch", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("should not call"));
    const id = await imported();
    expect(
      (await api(`/${id}/action`, "POST", { action: "process", version: 1 }))
        .status,
    ).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.tasks[0].status).toBe("failed");
    expect(detail.tasks[0].input_snapshot).toContain("合成测试");
    expect(detail.tasks[0].error).toContain("未配置");
  });
  it("mock AI produces drafts only, captures raw input and output", async () => {
    env.AI_TEXT_API_KEY = "mock-only-secret";
    env.AI_TEXT_MODEL = "mock-test-model";
    env.AI_TEXT_BASE_URL = "https://ai.example.com/v1";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title_zh: "合成 AI 文章",
                  content_zh: "合成正文",
                  title_en: "Synthetic AI article",
                  summary_en: "Synthetic summary",
                  content_en: "Synthetic content",
                  warnings: ["合成警告"],
                  keywords: ["测试"],
                }),
              },
            },
          ],
        }),
      ),
    );
    const id = await approved();
    expect(
      (await api(`/${id}/action`, "POST", { action: "process", version: 1 }))
        .status,
    ).toBe(200);
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.content.status).toBe("draft");
    expect(detail.content.version).toBe(2);
    expect(detail.content.reviewed_version).toBeNull();
    expect(detail.tasks[0].output_snapshot).toContain("合成 AI 文章");
    expect(detail.tasks[0].input_snapshot).not.toContain("mock-only-secret");
  });
  it("AI image output is really stored in R2 and selected as cover", async () => {
    env.AI_IMAGE_API_KEY = "mock-image-only";
    env.AI_IMAGE_MODEL = "mock-image-model";
    env.AI_IMAGE_BASE_URL = "https://ai.example.com/v1";
    const png = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ b64_json: Buffer.from(png).toString("base64") }],
        }),
      ),
    );
    const id = await imported();
    expect(
      (
        await api(`/${id}/action`, "POST", {
          action: "image",
          version: 1,
          prompt: "仅合成图片",
        })
      ).status,
    ).toBe(200);
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.images).toHaveLength(1);
    expect(detail.content.image).toContain("/cms/ai-content/");
    expect(r2.objects.get(detail.images[0].r2_key)).toEqual(png);
  });
  it("malformed AI output is retained as failure evidence", async () => {
    env.AI_TEXT_API_KEY = "mock-only";
    env.AI_TEXT_MODEL = "mock";
    env.AI_TEXT_BASE_URL = "https://ai.example.com/v1";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "NOT JSON synthetic output" } }],
        }),
      ),
    );
    const id = await imported();
    expect(
      (await api(`/${id}/action`, "POST", { action: "process", version: 1 }))
        .status,
    ).toBe(502);
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.tasks[0].output_snapshot).toBe("NOT JSON synthetic output");
    expect(detail.content.status).toBe("failed");
  });
  it("an in-flight AI output cannot overwrite later manual edits", async () => {
    env.AI_TEXT_API_KEY = "mock-only";
    env.AI_TEXT_MODEL = "mock";
    env.AI_TEXT_BASE_URL = "https://ai.example.com/v1";
    let release: (r: Response) => void = () => {};
    const waiting = new Promise<Response>((resolve) => {
      release = resolve;
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(() => waiting);
    const id = await imported();
    const task = api(`/${id}/action`, "POST", {
      action: "process",
      version: 1,
    });
    for (let tries = 0; tries < 100; tries++) {
      if (
        (
          db.sqlite
            .prepare("SELECT status FROM ai_contents WHERE id=?")
            .get(id) as any
        ).status === "processing"
      )
        break;
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(
      (await api(`/${id}`, "PUT", { version: 1, title_zh: "人工编辑优先" }))
        .status,
    ).toBe(200);
    release(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title_zh: "旧AI输出",
                  content_zh: "旧正文",
                  title_en: "Stale AI article",
                  summary_en: "Stale AI summary",
                  content_en: "Stale AI content",
                }),
              },
            },
          ],
        }),
      ),
    );
    expect((await task).status).toBe(409);
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.content.title_zh).toBe("人工编辑优先");
    expect(detail.content.version).toBe(2);
    expect(detail.tasks[0].status).toBe("cancelled");
    expect(detail.tasks[0].output_snapshot).toContain("旧AI输出");
  });
  it("facts/config use confirmation and never accept secret through API", async () => {
    db.sqlite.prepare("UPDATE ai_config SET config_json='{}' WHERE id=1").run();
    expect(
      (await api("/facts", "POST", { statement: "测试事实", confirmed: false }))
        .status,
    ).toBe(400);
    expect(
      (await api("/facts", "POST", { statement: "测试事实", confirmed: true }))
        .status,
    ).toBe(200);
    expect(((await (await api("/facts")).json()) as any).list).toHaveLength(1);
    await api("/facts/1", "DELETE");
    expect(((await (await api("/facts")).json()) as any).list).toHaveLength(0);
    expect(
      (await api("/config", "PUT", { AI_TEXT_API_KEY: "forbidden" })).status,
    ).toBe(400);
    const config = (await (await api("/config")).json()) as any;
    expect(config.text_configured).toBe(false);
    expect(config.schedule.enabled).toBe(false);
    expect(JSON.stringify(config)).not.toContain(env.ADMIN_JWT_SECRET);
  });
  it("rejects service query credentials and fragments at the API without storing or echoing them", async () => {
    for (const field of ["text_base_url", "image_base_url"]) {
      for (const suffix of ["?api_key=synthetic-url-secret", "#synthetic-url-secret", "?", "#"]) {
        const response = await api("/config", "PUT", { [field]: `https://ai.example.com/v1${suffix}` });
        expect(response.status).toBe(400);
        expect(await response.text()).not.toContain("synthetic-url-secret");
      }
    }
    expect((db.sqlite.prepare("SELECT config_json FROM ai_config WHERE id=1").get() as any).config_json).not.toContain("synthetic-url-secret");
    expect((await api("/config", "PUT", { text_base_url: "https://ai.example.com/v1/" })).status).toBe(200);
    expect((await (await api("/config")).json()).text_base_url).toBe("https://ai.example.com/v1");
  });
  it("fails closed on legacy and environment credential URLs without reflecting them or calling AI", async () => {
    env.AI_TEXT_API_KEY = "synthetic-api-test-only";
    env.AI_TEXT_MODEL = "synthetic-test-model";
    env.AI_TEXT_BASE_URL = "https://ai.example.com/v1?key=synthetic-env-secret";
    env.AI_IMAGE_BASE_URL = "https://ai.example.com/v1#synthetic-env-fragment";
    db.sqlite.prepare("UPDATE ai_config SET config_json=? WHERE id=1").run(JSON.stringify({ text_base_url: "https://ai.example.com/v1?key=synthetic-db-secret" }));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("must not call AI"));
    let response = await api("/config");
    expect(response.status).toBe(200);
    let config = await response.json();
    expect(config.text_base_url).toBe(""); expect(config.image_base_url).toBe(""); expect(config.text_configured).toBe(false);
    expect(JSON.stringify(config)).not.toContain("synthetic-db-secret"); expect(JSON.stringify(config)).not.toContain("synthetic-env");
    db.sqlite.prepare("UPDATE ai_config SET config_json='{}' WHERE id=1").run();
    response = await api("/config"); config = await response.json();
    expect(config.text_base_url).toBe(""); expect(JSON.stringify(config)).not.toContain("synthetic-env");
    const id = await imported();
    response = await api(`/${id}/action`, "POST", { action: "process", version: 1 });
    expect(response.status).toBe(503); expect(await response.text()).not.toContain("synthetic-env");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("retains signed image download URLs while rejecting them as service base URLs", () => {
    const signed = "https://media.example.com/image.png?signature=synthetic-download-signature";
    expect(publicHTTPS(signed)).toBe(signed);
    expect(() => publicBaseURL(signed)).toThrow("查询参数");
  });
});
describe("publisher SQL transactions and recovery", () => {
  it("publishes once into original news with JSON paragraphs and SEO, preserves old rows", async () => {
    const before = (
      db.sqlite.prepare("SELECT COUNT(*) n FROM news").get() as any
    ).n;
    const { id, scheduleId } = await scheduled();
    expect((await publishSchedule(env, scheduleId)).published).toBe(true);
    expect((await publishSchedule(env, scheduleId)).claimed).toBe(false);
    const news = db.sqlite
      .prepare("SELECT * FROM news WHERE ai_content_id=?")
      .get(id) as any;
    expect(news.published).toBe(1);
    expect(JSON.parse(news.content_zh)[0]).toContain("仅用于测试");
    expect(news.published_at).toMatch(/Z$/);
    expect(
      (db.sqlite.prepare("SELECT COUNT(*) n FROM news").get() as any).n,
    ).toBe(before + 1);
    expect(
      (await api(`/${id}`, "PUT", { version: 1, title_zh: "不能绕过" })).status,
    ).toBe(409);
    expect((await api(`/${id}`, "DELETE", { version: 1 })).status).toBe(409);
  });
  it("two concurrent workers claim at most one publication", async () => {
    const { id, scheduleId } = await scheduled();
    const results = await Promise.all([
      publishSchedule(env, scheduleId),
      publishSchedule(env, scheduleId),
    ]);
    expect(results.filter((r) => r.published)).toHaveLength(1);
    expect(
      (
        db.sqlite
          .prepare("SELECT COUNT(*) n FROM news WHERE ai_content_id=?")
          .get(id) as any
      ).n,
    ).toBe(1);
  });
  it("cancel between claim and batch blocks insertion in transaction", async () => {
    const { id, scheduleId } = await scheduled();
    db.beforeBatch = () => {
      db.sqlite
        .prepare(
          "UPDATE ai_contents SET status='draft',version=2,reviewed_version=NULL WHERE id=?",
        )
        .run(id);
      db.sqlite
        .prepare(
          "UPDATE ai_schedules SET status='cancelled',lease_token=NULL WHERE id=?",
        )
        .run(scheduleId);
    };
    expect((await publishSchedule(env, scheduleId)).published).toBe(false);
    expect(
      db.sqlite.prepare("SELECT id FROM news WHERE ai_content_id=?").get(id),
    ).toBeUndefined();
  });
  it("DB insertion failure rolls back news, schedules retry, later succeeds", async () => {
    const { id, scheduleId } = await scheduled();
    db.failNewsInsert = 1;
    expect((await publishSchedule(env, scheduleId)).published).toBe(false);
    expect(
      (
        db.sqlite
          .prepare("SELECT status FROM ai_schedules WHERE id=?")
          .get(scheduleId) as any
      ).status,
    ).toBe("retry");
    expect(
      db.sqlite.prepare("SELECT id FROM news WHERE ai_content_id=?").get(id),
    ).toBeUndefined();
    db.sqlite
      .prepare("UPDATE ai_schedules SET next_retry_at=NULL WHERE id=?")
      .run(scheduleId);
    expect((await publishSchedule(env, scheduleId)).published).toBe(true);
  });
  it("recovers expired lease and enforces max attempts with manual retry", async () => {
    const { id, scheduleId } = await scheduled();
    db.sqlite
      .prepare(
        "UPDATE ai_schedules SET status='running',lease_token='dead-worker',lease_until='2020-01-01T00:00:00.000Z',attempts=1 WHERE id=?",
      )
      .run(scheduleId);
    expect((await runPublisher(env)).published).toBe(1);
    expect(
      (
        db.sqlite
          .prepare("SELECT attempts FROM ai_schedules WHERE id=?")
          .get(scheduleId) as any
      ).attempts,
    ).toBe(2);
    db.sqlite
      .prepare(
        "UPDATE content_sources SET file_hash='different-test-hash' WHERE id=(SELECT source_id FROM ai_contents WHERE id=?)",
      )
      .run(id);
    const another = await scheduled();
    db.sqlite
      .prepare(
        "UPDATE ai_schedules SET status='running',lease_until='2020-01-01T00:00:00.000Z',attempts=5 WHERE id=?",
      )
      .run(another.scheduleId);
    await runPublisher(env);
    expect(
      (
        db.sqlite
          .prepare("SELECT status FROM ai_contents WHERE id=?")
          .get(another.id) as any
      ).status,
    ).toBe("failed");
    expect(
      (
        await api(`/${another.id}/action`, "POST", {
          action: "retry",
          version: 1,
        })
      ).status,
    ).toBe(200);
  });
  it("disabled Cron skips even approved due schedules, manual publication still works", async () => {
    const { scheduleId } = await scheduled();
    db.sqlite.prepare("UPDATE ai_config SET config_json='{}' WHERE id=1").run();
    expect((await runPublisher(env)).skipped).toBe(true);
    expect(
      (
        db.sqlite
          .prepare("SELECT status FROM ai_schedules WHERE id=?")
          .get(scheduleId) as any
      ).status,
    ).toBe("pending");
    expect((await publishSchedule(env, scheduleId)).published).toBe(true);
  });
  it("does not expose a public worker publishing endpoint", async () => {
    expect((await publisherWorker.fetch()).status).toBe(404);
  });
});
describe("structured imports and withdrawal revisions", () => {
  it("imports labelled metadata, SEO and only identified article body without AI", async () => {
    const lines = [
      "计划说明：下面是测试文章",
      "标题：明确测试标题",
      "分类：技术文章",
      "摘要：明确摘要",
      "SEO标题：测试SEO",
      "SEO描述：测试描述",
      "关键词：测试,弹簧",
      "正文：正文第一段",
      "正文第二段",
    ];
    const x = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map((l) => `<w:p><w:r><w:t>${l}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`;
    const form = new FormData();
    form.append(
      "file",
      new File([zipSync({ "word/document.xml": strToU8(x) })], "labelled.docx"),
    );
    const response = await api("/import", "POST", form);
    expect(response.status).toBe(200);
    const { id } = (await response.json()) as any;
    const detail = (await (await api(`/${id}`)).json()) as any;
    expect(detail.content.title_zh).toBe("明确测试标题");
    expect(detail.content.category_en).toBe("Technical Article");
    expect(detail.content.seo_title).toBe("测试SEO");
    expect(detail.content.content_zh).toBe("正文第一段\n\n正文第二段");
    expect(detail.content.content_zh).not.toContain("计划说明");
    expect(JSON.parse(detail.content.keywords)).toEqual(["测试", "弹簧"]);
  });
  it("imports styled Word sections and alias tables, retaining source without publishing or overwriting edits", async () => {
    const paragraph = (text: string, style = "") => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
    const table = (rows: string[][]) => `<w:tbl>${rows.map((row) => `<w:tr>${row.map((cell) => `<w:tc>${paragraph(cell)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
    const x = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${[
      paragraph("匿名材料选型示例", "Heading1"),
      paragraph("SEO 标题：匿名 SEO 示例"),
      paragraph("SEO 描述：匿名描述，不包含企业能力承诺。"),
      paragraph("关键词：匿名材料，匿名选型"),
      paragraph("所属分类：技术文章"),
      paragraph("正文", "Heading2"), paragraph("匿名正文第一段。"),
      table([["参数", "材料甲", "材料乙"], ["匿名指标", "值甲", "值乙"]]),
      paragraph("匿名正文第二段。"),
      paragraph("适合配图建议", "Heading2"), paragraph("匿名材料对比图。"),
      paragraph("内部链接建议", "Heading2"),
      table([["位置", "目标页面", "锚文本"], ["首段", "/products", "匿名产品"]]),
      paragraph("References", "Heading2"), paragraph("匿名参考说明。"),
    ].join("")}</w:body></w:document>`;
    const bytes = zipSync({ "word/document.xml": strToU8(x) }, { mtime: new Date("2020-01-01T00:00:00Z") });
    const upload = () => {
      const form = new FormData();
      form.append("file", new File([bytes], "anonymous-layout.md.docx"));
      return api("/import", "POST", form);
    };
    const before = (db.sqlite.prepare("SELECT COUNT(*) n FROM news").get() as any).n;
    const response = await upload();
    expect(response.status).toBe(200);
    const { id, warnings } = await response.json() as any;
    let detail = await (await api(`/${id}`)).json() as any;
    expect(detail.content.title_zh).toBe("匿名材料选型示例");
    expect(detail.content.category_zh).toBe("技术文章");
    expect(detail.content.category_en).toBe("Technical Article");
    expect(detail.content.seo_title).toBe("匿名 SEO 示例");
    expect(detail.content.content_zh).toBe("匿名正文第一段。\n\n参数\t材料甲\t材料乙\n匿名指标\t值甲\t值乙\n\n匿名正文第二段。");
    expect(JSON.parse(detail.content.image_suggestions)).toEqual(["匿名材料对比图。"]);
    expect(JSON.parse(detail.content.internal_links).join("\n")).toContain("首段\t/products\t匿名产品");
    expect(detail.content.content_zh).not.toMatch(/匿名材料对比图|References|匿名参考说明/);
    expect(detail.source.raw_text).toContain("匿名参考说明。");
    expect(JSON.parse(detail.source.parsed_json).tables).toHaveLength(2);
    expect(warnings.join("\n")).not.toMatch(/未识别明确标题|未识别正文标识|未提取 category_zh/);
    expect(warnings.join("\n")).toContain("尚未核实");
    expect((db.sqlite.prepare("SELECT COUNT(*) n FROM news").get() as any).n).toBe(before);
    expect((db.sqlite.prepare("SELECT COUNT(*) n FROM ai_facts").get() as any).n).toBe(0);
    expect((await api(`/${id}/action`, "POST", { action: "publish_now", version: 1 })).status).toBe(409);
    expect(new Uint8Array(await (await api(`/sources/${detail.source.id}`)).arrayBuffer())).toEqual(bytes);
    expect((await api(`/${id}`, "PUT", { version: 1, title_zh: "管理员保留的修改" })).status).toBe(200);
    const duplicate = await (await upload()).json() as any;
    expect(duplicate).toMatchObject({ duplicate: true, id });
    detail = await (await api(`/${id}`)).json() as any;
    expect(detail.content.title_zh).toBe("管理员保留的修改");
    expect(detail.content.version).toBe(2);
    expect(r2.objects.size).toBe(1);
  });
  it("withdraws atomically, edits offline, requires fresh review and republishes same news ID", async () => {
    const { id, scheduleId } = await scheduled();
    await publishSchedule(env, scheduleId);
    const original = db.sqlite
      .prepare("SELECT id FROM news WHERE ai_content_id=?")
      .get(id) as any;
    expect(
      (await api(`/${id}/action`, "POST", { action: "withdraw", version: 1 }))
        .status,
    ).toBe(200);
    expect(
      (
        db.sqlite
          .prepare("SELECT published FROM news WHERE id=?")
          .get(original.id) as any
      ).published,
    ).toBe(0);
    expect(
      (
        await api(`/${id}`, "PUT", {
          version: 2,
          title_zh: "修订标题",
          content_zh: "修订正文",
          title_en: "Revised synthetic title",
          content_en: "Revised synthetic content",
          summary_en: "Revised synthetic summary",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api(`/${id}/action`, "POST", {
          action: "publish_now",
          version: 3,
        })
      ).status,
    ).toBe(409);
    await api(`/${id}/action`, "POST", { action: "submit_review", version: 3 });
    await api(`/${id}/action`, "POST", {
      action: "approve",
      version: 3,
      acknowledge_warnings: true,
    });
    const response = await api(`/${id}/action`, "POST", {
      action: "publish_now",
      version: 3,
    });
    expect(response.status).toBe(200);
    const latest = db.sqlite
      .prepare("SELECT * FROM news WHERE ai_content_id=?")
      .get(id) as any;
    expect(latest.id).toBe(original.id);
    expect(latest.title_zh).toBe("修订标题");
    expect(latest.published).toBe(1);
    expect(JSON.parse(latest.content_zh)).toEqual(["修订正文"]);
    expect(
      (
        db.sqlite
          .prepare("SELECT COUNT(*) n FROM news WHERE ai_content_id=?")
          .get(id) as any
      ).n,
    ).toBe(1);
    expect(((await (await api(`/${id}`)).json()) as any).reviews).toHaveLength(
      2,
    );
  });
  it("rejects invalid category through direct editing and empty category at review", async () => {
    const id = await imported();
    expect(
      (await api(`/${id}`, "PUT", { version: 1, category_zh: "非法分类" }))
        .status,
    ).toBe(400);
    expect(
      (
        await api(`/${id}/action`, "POST", {
          action: "submit_review",
          version: 1,
        })
      ).status,
    ).toBe(409);
  });
});
describe("pure validators", () => {
  it("UTC schedule and paragraph conversion", () => {
    expect(() => utcSchedule("2027-01-01 12:00")).toThrow();
    expect(utcSchedule("2030-01-01T00:00:00Z")).toBe(
      "2030-01-01T00:00:00.000Z",
    );
    expect(paragraphsJSON("第一段\n\n第二段")).toBe('["第一段","第二段"]');
    expect(retryAt(1, 0)).toBe("1970-01-01T00:01:00.000Z");
  });
  it("rejects local service URL and validates actual image headers", () => {
    const old = {
      text_model: "",
      image_model: "",
      text_base_url: "",
      image_base_url: "",
      schedule: DEFAULT_SCHEDULE,
    };
    expect(() =>
      validateConfig({ text_base_url: "https://127.0.0.1" }, old),
    ).toThrow();
    expect(() =>
      validateConfig({ text_base_url: "http://ai.example.com" }, old),
    ).toThrow();
    expect(imageMime(strToU8("<svg/>"))).toBeNull();
    expect(() =>
      assertReviewed({
        version: 2,
        reviewed_version: 1,
        status: "approved",
        reviewed_by: "admin",
      } as any),
    ).toThrow();
  });
});
