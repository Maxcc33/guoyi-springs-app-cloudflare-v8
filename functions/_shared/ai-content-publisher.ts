import {
  ContentRow,
  assertReviewed,
  CATEGORIES,
  nowUTC,
  paragraphsJSON,
  sanitizeError,
} from "./ai-content";
export interface PublisherEnv {
  DB: D1Database;
}
export const MAX_ATTEMPTS = 5;
export function retryAt(attempt: number, now = Date.now()): string {
  return new Date(
    now + Math.min(60, 2 ** Math.max(0, attempt - 1)) * 60000,
  ).toISOString();
}
interface Schedule {
  id: number;
  content_id: number;
  version: number;
  status: string;
  attempts: number;
  scheduled_at: string;
  lease_token: string | null;
  lease_until: string | null;
}
export async function publishSchedule(
  env: PublisherEnv,
  id: number,
  clock = nowUTC(),
): Promise<{ published: boolean; claimed: boolean }> {
  const token = crypto.randomUUID(),
    lease = new Date(new Date(clock).getTime() + 120000).toISOString();
  const claim = await env.DB.prepare(
    `UPDATE ai_schedules SET status='running',lease_token=?,lease_until=?,attempts=attempts+1
 WHERE id=? AND attempts<? AND scheduled_at<=? AND ((status IN ('pending','retry') AND (next_retry_at IS NULL OR next_retry_at<=?)) OR (status='running' AND lease_until<=?))
 AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=ai_schedules.content_id AND c.status='scheduled' AND c.version=ai_schedules.version AND c.reviewed_version=c.version AND c.reviewed_by IS NOT NULL AND c.reviewed_by!='')`,
  )
    .bind(token, lease, id, MAX_ATTEMPTS, clock, clock, clock)
    .run();
  if (!claim.meta.changes) return { published: false, claimed: false };
  try {
    const schedule = await env.DB.prepare(
      "SELECT * FROM ai_schedules WHERE id=? AND lease_token=?",
    )
      .bind(id, token)
      .first<Schedule>();
    if (!schedule) return { published: false, claimed: true };
    const content = await env.DB.prepare("SELECT * FROM ai_contents WHERE id=?")
      .bind(schedule.content_id)
      .first<ContentRow>();
    if (!content) throw new Error("工作稿不存在");
    assertReviewed(content);
    const guard = `c.id=? AND c.status='scheduled' AND c.version=? AND c.reviewed_version=c.version AND c.reviewed_by IS NOT NULL AND c.reviewed_by!='' AND trim(c.title_en)!='' AND trim(c.summary_en)!='' AND trim(c.content_en)!='' AND EXISTS(SELECT 1 FROM ai_schedules s WHERE s.id=? AND s.content_id=c.id AND s.version=c.version AND s.status='running' AND s.lease_token=? AND s.lease_until>?)`;
    const result = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO news(title_zh,title_en,category_zh,category_en,summary_zh,summary_en,content_zh,content_en,image,published,sort_order,updated_at,ai_content_id,seo_title,seo_description,keywords,published_at)
    SELECT c.title_zh,c.title_en,c.category_zh,?,c.summary_zh,c.summary_en,?,?,c.image,1,0,?,c.id,c.seo_title,c.seo_description,c.keywords,? FROM ai_contents c WHERE ${guard}
    ON CONFLICT(ai_content_id) WHERE ai_content_id IS NOT NULL DO UPDATE SET
    title_zh=excluded.title_zh,title_en=excluded.title_en,category_zh=excluded.category_zh,category_en=excluded.category_en,
    summary_zh=excluded.summary_zh,summary_en=excluded.summary_en,content_zh=excluded.content_zh,content_en=excluded.content_en,
    image=excluded.image,published=1,updated_at=excluded.updated_at,seo_title=excluded.seo_title,
    seo_description=excluded.seo_description,keywords=excluded.keywords,published_at=excluded.published_at
    WHERE news.published=0`,
      ).bind(
        CATEGORIES[content.category_zh],
        paragraphsJSON(content.content_zh),
        paragraphsJSON(content.content_en),
        clock,
        clock,
        content.id,
        schedule.version,
        id,
        token,
        clock,
      ),
      env.DB.prepare(
        `UPDATE ai_contents AS c SET status='published',news_id=(SELECT n.id FROM news n WHERE n.ai_content_id=c.id),scheduled_at=NULL,operation_token=NULL,updated_at=? WHERE ${guard} AND EXISTS(SELECT 1 FROM news n WHERE n.ai_content_id=c.id AND n.published=1)`,
      ).bind(clock, content.id, schedule.version, id, token, clock),
      env.DB.prepare(
        `UPDATE ai_schedules SET status='published',lease_token=NULL,lease_until=NULL,last_error=NULL,next_retry_at=NULL WHERE id=? AND status='running' AND lease_token=? AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=ai_schedules.content_id AND c.status='published' AND c.version=ai_schedules.version AND c.reviewed_version=c.version AND c.news_id IS NOT NULL)`,
      ).bind(id, token),
      env.DB.prepare(
        `INSERT INTO ai_publish_logs(content_id,schedule_id,status,message,attempt,created_at) SELECT content_id,id,'published','已原子发布到现有 news',attempts,? FROM ai_schedules WHERE id=? AND status='published' AND EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=ai_schedules.content_id AND c.news_id IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM ai_publish_logs l WHERE l.schedule_id=ai_schedules.id AND l.status='published')`,
      ).bind(clock, id),
    ]);
    if (!result[1].meta.changes) {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE ai_schedules SET status='cancelled',lease_token=NULL,lease_until=NULL,last_error='审核、版本或排期已变化' WHERE id=? AND status='running' AND lease_token=?",
        ).bind(id, token),
        env.DB.prepare(
          "INSERT INTO ai_publish_logs(content_id,schedule_id,status,message,attempt) SELECT content_id,id,'cancelled','并发变更使发布守卫失效',attempts FROM ai_schedules WHERE id=? AND status='cancelled'",
        ).bind(id),
      ]);
      return { published: false, claimed: true };
    }
    return { published: true, claimed: true };
  } catch (error) {
    const message = sanitizeError(error),
      next = retryAt(
        (
          await env.DB.prepare("SELECT attempts FROM ai_schedules WHERE id=?")
            .bind(id)
            .first<{ attempts: number }>()
        )?.attempts || 1,
        new Date(clock).getTime(),
      );
    // Check ownership before clearing the lease, so a late executor cannot fail
    // a same-version schedule created by a human retry or duplicate its logs.
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE ai_contents SET status='failed',updated_at=? WHERE status='scheduled' AND EXISTS(SELECT 1 FROM ai_schedules s WHERE s.id=? AND s.content_id=ai_contents.id AND s.version=ai_contents.version AND s.status='running' AND s.lease_token=? AND s.attempts>=? AND NOT EXISTS(SELECT 1 FROM ai_schedules newer WHERE newer.content_id=s.content_id AND newer.version=s.version AND newer.id>s.id))`,
      ).bind(clock, id, token, MAX_ATTEMPTS),
      env.DB.prepare(
        "INSERT INTO ai_publish_logs(content_id,schedule_id,status,message,attempt,created_at) SELECT content_id,id,CASE WHEN attempts>=? THEN 'failed' ELSE 'retry' END,?,attempts,? FROM ai_schedules WHERE id=? AND status='running' AND lease_token=?",
      ).bind(MAX_ATTEMPTS, message, clock, id, token),
      env.DB.prepare(
        `UPDATE ai_schedules SET status=CASE WHEN attempts>=? THEN 'failed' ELSE 'retry' END,last_error=?,next_retry_at=?,lease_token=NULL,lease_until=NULL WHERE id=? AND status='running' AND lease_token=?`,
      ).bind(MAX_ATTEMPTS, message, next, id, token),
    ]);
    return { published: false, claimed: true };
  }
}
export async function runPublisher(
  env: PublisherEnv,
  clock = nowUTC(),
  limit = 20,
) {
  const config = await env.DB.prepare(
    "SELECT config_json FROM ai_config WHERE id=1",
  ).first<{ config_json: string }>();
  let enabled = false;
  try {
    enabled =
      JSON.parse(config?.config_json || "{}").schedule?.enabled === true;
  } catch {}
  if (!enabled)
    return { checked: 0, published: 0, skipped: true, reason: "disabled" };
  // Recover max-attempt leases after termination; retries require a human action after the cap.
  // Historical failures remain for audit, but only the latest same-version
  // schedule may fail the content: manual retry does not increment its version.
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO ai_publish_logs(content_id,schedule_id,status,message,attempt,created_at) SELECT content_id,id,'failed','发布 lease 到期且已达重试上限',attempts,? FROM ai_schedules WHERE status='running' AND lease_until<=? AND attempts>=?",
    ).bind(clock, clock, MAX_ATTEMPTS),
    env.DB.prepare(
      "UPDATE ai_schedules SET status='failed',last_error='发布 lease 到期且已达重试上限',lease_token=NULL,lease_until=NULL WHERE status='running' AND lease_until<=? AND attempts>=?",
    ).bind(clock, MAX_ATTEMPTS),
    env.DB.prepare(
      "UPDATE ai_contents SET status='failed',updated_at=? WHERE status='scheduled' AND EXISTS(SELECT 1 FROM ai_schedules s WHERE s.content_id=ai_contents.id AND s.version=ai_contents.version AND s.status='failed' AND NOT EXISTS(SELECT 1 FROM ai_schedules newer WHERE newer.content_id=s.content_id AND newer.version=s.version AND newer.id>s.id))",
    ).bind(clock),
    env.DB.prepare(
      "INSERT INTO ai_publish_logs(content_id,schedule_id,status,message,attempt,created_at) SELECT content_id,id,'cancelled','工作稿状态或审核版本已变化',attempts,? FROM ai_schedules WHERE status IN ('pending','retry','running') AND NOT EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=ai_schedules.content_id AND c.version=ai_schedules.version AND c.reviewed_version=c.version AND c.reviewed_by IS NOT NULL AND c.reviewed_by!='' AND c.status='scheduled')",
    ).bind(clock),
    env.DB.prepare(
      "UPDATE ai_schedules SET status='cancelled',lease_token=NULL,lease_until=NULL,last_error='工作稿状态或审核版本已变化' WHERE status IN ('pending','retry','running') AND NOT EXISTS(SELECT 1 FROM ai_contents c WHERE c.id=ai_schedules.content_id AND c.version=ai_schedules.version AND c.reviewed_version=c.version AND c.reviewed_by IS NOT NULL AND c.reviewed_by!='' AND c.status='scheduled')",
    ),
  ]);
  const due = await env.DB.prepare(
    "SELECT id FROM ai_schedules WHERE scheduled_at<=? AND attempts<? AND ((status IN ('pending','retry') AND (next_retry_at IS NULL OR next_retry_at<=?)) OR (status='running' AND lease_until<=?)) ORDER BY scheduled_at,id LIMIT ?",
  )
    .bind(clock, MAX_ATTEMPTS, clock, clock, Math.min(50, Math.max(1, limit)))
    .all<{ id: number }>();
  let published = 0;
  for (const row of due.results) {
    if ((await publishSchedule(env, row.id, clock)).published) published++;
  }
  return { checked: due.results.length, published };
}
