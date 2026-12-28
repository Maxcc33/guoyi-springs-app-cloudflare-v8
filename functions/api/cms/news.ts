import { requireAdmin, corsHeaders, jsonResponse, AdminEnv } from '../../_shared/auth';

const categories: Record<string, string> = {
  '技术文章': 'Technical Article',
  '公司动态': 'Company News',
  '客户案例': 'Customer Case',
};

export const onRequestOptions: PagesFunction<AdminEnv> = async ({ request }) =>
  new Response(null, { status: 204, headers: corsHeaders(request) });

export const onRequestGet: PagesFunction<AdminEnv> = async ({ request, env }) => {
  try {
    const url = new URL(request.url);
    const isAdmin = !!(await requireAdmin(request, env));
    const page = Math.max(1, Math.min(100000, Number.parseInt(url.searchParams.get('page') || '1') || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get('limit') || '20') || 20));
    const conditions = [
      ...(isAdmin ? [] : ['n.published = 1']),
      "NOT EXISTS (SELECT 1 FROM ai_contents ac WHERE ac.id = n.ai_content_id AND ac.status = 'archived')",
    ];
    const where = `WHERE ${conditions.join(' AND ')}`;
    const rows = await env.DB.prepare(
      `SELECT id, title_zh, title_en, category_zh, category_en, summary_zh, summary_en,
       image, published, sort_order, created_at, published_at, ai_content_id,
       seo_title, seo_description, keywords FROM news n ${where}
       ORDER BY n.sort_order ASC, COALESCE(n.published_at, n.created_at) DESC LIMIT ? OFFSET ?`
    ).bind(limit, (page - 1) * limit).all();
    const total = await env.DB.prepare(`SELECT COUNT(*) as count FROM news n ${where}`).first<{ count: number }>();
    return jsonResponse({ list: rows.results, total: total?.count || 0, page, limit }, 200, request);
  } catch (error) {
    console.error('News list failed', error);
    return jsonResponse({ error: '新闻加载失败，请检查数据库迁移是否已完成' }, 500, request);
  }
};

export const onRequestPost: PagesFunction<AdminEnv> = async ({ request, env }) => {
  const admin = await requireAdmin(request, env);
  if (!admin) return jsonResponse({ error: '未授权' }, 401, request);
  try {
    const body = await request.json() as Record<string, unknown>;
    if (typeof body.title_zh !== 'string' || !body.title_zh.trim()) {
      return jsonResponse({ error: '标题不能为空' }, 400, request);
    }
    const category = body.category_zh === undefined ? '技术文章' : String(body.category_zh);
    if (!categories[category]) return jsonResponse({ error: '请选择技术文章、公司动态或客户案例' }, 400, request);
    if (body.published !== undefined && body.published !== 0 && body.published !== 1) {
      return jsonResponse({ error: '发布状态不正确' }, 400, request);
    }
    const text = (key: string) => typeof body[key] === 'string' ? (body[key] as string).trim() : '';
    const result = await env.DB.prepare(
      `INSERT INTO news (title_zh, title_en, category_zh, category_en, summary_zh, summary_en,
       content_zh, content_en, image, published, sort_order, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    ).bind(
      text('title_zh'), text('title_en'), category, categories[category],
      text('summary_zh'), text('summary_en'), text('content_zh'), text('content_en'), text('image'),
      body.published ?? 0, Number.isSafeInteger(body.sort_order) ? body.sort_order : 0,
    ).run();
    return jsonResponse({ success: true, id: result.meta.last_row_id }, 201, request);
  } catch (error) {
    console.error('Create news failed', error);
    return jsonResponse({ error: '创建失败' }, 500, request);
  }
};
