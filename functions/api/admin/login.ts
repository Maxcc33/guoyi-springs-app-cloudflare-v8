import { createToken, verifyPassword, hashPassword, passwordNeedsUpgrade, corsHeaders, jsonResponse, AdminEnv } from '../../_shared/auth';

const LOGIN_ERROR = { error: '用户名或密码错误' };
const WINDOW_SECONDS = 15 * 60;
const MAX_ATTEMPTS = 30;

export const onRequestOptions: PagesFunction<AdminEnv> = async ({ request }) => {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
};

// 使用独立表；先应用文档中的迁移。不依赖单个 Worker isolate 的内存状态。
async function consumeLoginAttempt(request: Request, env: AdminEnv): Promise<number> {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare('DELETE FROM admin_login_attempts WHERE window_start < ?')
    .bind(now - 86400).run();
  const row = await env.DB.prepare(`
    INSERT INTO admin_login_attempts (bucket_key, attempts, window_start) VALUES (?, 1, ?)
    ON CONFLICT(bucket_key) DO UPDATE SET
      attempts = CASE WHEN window_start <= ? THEN 1 ELSE attempts + 1 END,
      window_start = CASE WHEN window_start <= ? THEN excluded.window_start ELSE window_start END
    RETURNING attempts, window_start
  `).bind(key, now, now - WINDOW_SECONDS, now - WINDOW_SECONDS)
    .first<{ attempts: number; window_start: number }>();
  if (!row) throw new Error('Login limiter unavailable');
  return row.attempts > MAX_ATTEMPTS ? Math.max(1, row.window_start + WINDOW_SECONDS - now) : 0;
}

export const onRequestPost: PagesFunction<AdminEnv> = async ({ request, env }) => {
  try {
    if (typeof env.ADMIN_JWT_SECRET !== 'string' || !env.ADMIN_JWT_SECRET.trim() || !env.DB) {
      console.error('Admin login configuration unavailable');
      return jsonResponse({ error: '服务暂不可用' }, 503, request);
    }

    let body: unknown;
    try {
      if (Number(request.headers.get('Content-Length')) > 8192) return jsonResponse(LOGIN_ERROR, 401, request);
      const text = await request.text();
      if (text.length > 8192) return jsonResponse(LOGIN_ERROR, 401, request);
      body = JSON.parse(text);
    } catch {
      return jsonResponse(LOGIN_ERROR, 401, request);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse(LOGIN_ERROR, 401, request);
    const { username, password } = body as Record<string, unknown>;
    if (typeof username !== 'string' || !username.trim() || username.length > 256
      || typeof password !== 'string' || !password.length || password.length > 1024) {
      return jsonResponse(LOGIN_ERROR, 401, request);
    }

    const retryAfter = await consumeLoginAttempt(request, env);
    if (retryAfter) {
      const response = jsonResponse({ error: '请求过于频繁，请稍后重试' }, 429, request);
      response.headers.set('Retry-After', String(retryAfter));
      return response;
    }

    const admin = await env.DB.prepare('SELECT id, username, password_hash FROM admins WHERE username = ?')
      .bind(username.trim()).first<{ id: number; username: string; password_hash: string }>();
    if (!admin || !(await verifyPassword(password, admin.password_hash, env))) {
      return jsonResponse(LOGIN_ERROR, 401, request);
    }

    if (passwordNeedsUpgrade(admin.password_hash)) {
      const newHash = await hashPassword(password);
      // CAS 防止并发登录的迁移覆盖另一请求刚修改的新密码。
      const result = await env.DB.prepare('UPDATE admins SET password_hash = ? WHERE id = ? AND password_hash = ?')
        .bind(newHash, admin.id, admin.password_hash).run();
      if (result.meta.changes !== 1) return jsonResponse(LOGIN_ERROR, 401, request);
    }

    const token = await createToken({ id: admin.id, username: admin.username }, env.ADMIN_JWT_SECRET);
    return jsonResponse({ token, username: admin.username }, 200, request);
  } catch {
    // 不向客户端泄漏 SQL、绑定信息、堆栈、密码或哈希。
    console.error('Admin login failed');
    return jsonResponse({ error: '服务暂不可用' }, 503, request);
  }
};
