interface SitemapEnv { DB: D1Database; }

export const onRequestGet: PagesFunction<SitemapEnv> = async ({ env }) => {
  try {
    // 只列出存在的前台路由；产品当前使用 /products 内的展示而无 /products/:id 路由。
    const core = ['/', '/products', '/about', '/news', '/contact'];
    const news = await env.DB.prepare('SELECT id, updated_at FROM news WHERE published = 1 ORDER BY id ASC LIMIT 45000').all<{ id: number; updated_at: string }>();
    const xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'];
    for (const path of core) xml.push(`<url><loc>https://guoyisprings.com${path}</loc></url>`);
    for (const row of news.results) {
      const day = /^\d{4}-\d{2}-\d{2}/.test(row.updated_at) ? row.updated_at.slice(0, 10) : '';
      xml.push(`<url><loc>https://guoyisprings.com/news/${Number(row.id)}</loc>${day ? `<lastmod>${day}</lastmod>` : ''}</url>`);
    }
    xml.push('</urlset>');
    return new Response(xml.join('\n'), { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
  } catch (error) {
    console.error('Sitemap generation failed', error);
    return new Response('Sitemap temporarily unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
};
