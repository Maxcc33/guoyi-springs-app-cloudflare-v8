import { requireAdmin, hashPassword, verifyPassword, corsHeaders, jsonResponse, AdminEnv } from '../../_shared/auth';

export const onRequestOptions: PagesFunction<AdminEnv> = async ({ request }) => {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
};

export const onRequestPut: PagesFunction<AdminEnv> = async ({ request, env }) => {
  const admin = await requireAdmin(request, env);
  if (!admin) return jsonResponse({ error: '未授权' }, 401, request);

  try {
    let body: unknown;
    try {
      if (Number(request.headers.get('Content-Length')) > 16384) {
        return jsonResponse({ error: '密码格式不正确' }, 400, request);
      }
      const text = await request.text();
      if (text.length > 16384) return jsonResponse({ error: '密码格式不正确' }, 400, request);
      body = JSON.parse(text);
    } catch {
      return jsonResponse({ error: '密码格式不正确' }, 400, request);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ error: '密码格式不正确' }, 400, request);
    }
    const { oldPassword, newPassword } = body as Record<string, unknown>;
    if (typeof oldPassword !== 'string' || !oldPassword.length || oldPassword.length > 1024
      || typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 1024) {
      return jsonResponse({ error: '新密码需6至1024位，旧密码不能为空' }, 400, request);
    }

    const row = await env.DB.prepare('SELECT password_hash FROM admins WHERE id = ? AND username = ?')
      .bind(admin.id, admin.username).first<{ password_hash: string }>();
    if (!row || !(await verifyPassword(oldPassword, row.password_hash, env))) {
      return jsonResponse({ error: '旧密码错误' }, 400, request);
    }

    const newHash = await hashPassword(newPassword);
    const result = await env.DB.prepare('UPDATE admins SET password_hash = ? WHERE id = ? AND password_hash = ?')
      .bind(newHash, admin.id, row.password_hash).run();
    if (result.meta.changes !== 1) return jsonResponse({ error: '密码已变更，请重试' }, 409, request);

    return jsonResponse({ success: true }, 200, request);
  } catch {
    return jsonResponse({ error: '服务器错误' }, 500, request);
  }
};
