export interface ArticleMetaInput {
  id: number;
  title: string;
  description: string;
  keywords?: string;
  image?: string;
  publishedAt?: string;
  updatedAt?: string;
  language?: 'zh' | 'en';
}

// 返回清理函数，防止 SPA 导航后残留上一篇文章的 metadata。
export function mountArticleMeta(article: ArticleMetaInput): () => void {
  const oldTitle = document.title;
  const restorers: (() => void)[] = [];
  document.title = `${article.title} | ${article.language === 'en' ? 'Guoyi Springs' : '国益弹簧'}`;
  const setMeta = (selector: string, name: string, value: string, property = false) => {
    let element = document.head.querySelector<HTMLMetaElement>(selector);
    if (element) {
      const previous = element.content;
      restorers.push(() => { element!.content = previous; });
    } else {
      element = document.createElement('meta');
      element.setAttribute(property ? 'property' : 'name', name);
      document.head.appendChild(element);
      const created = element;
      restorers.push(() => created.remove());
    }
    element.content = value;
  };
  const canonical = `https://guoyisprings.com/news/${article.id}`;
  setMeta('meta[name="description"]', 'description', article.description);
  setMeta('meta[name="keywords"]', 'keywords', article.keywords || '');
  setMeta('meta[property="og:type"]', 'og:type', 'article', true);
  setMeta('meta[property="og:title"]', 'og:title', article.title, true);
  setMeta('meta[property="og:description"]', 'og:description', article.description, true);
  setMeta('meta[property="og:url"]', 'og:url', canonical, true);
  setMeta('meta[property="og:image"]', 'og:image', article.image || '', true);
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (link) {
    const old = link.href;
    restorers.push(() => { link!.href = old; });
  } else {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.appendChild(link);
    const created = link;
    restorers.push(() => created.remove());
  }
  link.href = canonical;
  const schema = document.createElement('script');
  schema.type = 'application/ld+json';
  schema.dataset.aiArticleMeta = 'true';
  schema.textContent = JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Article',
    headline: article.title, description: article.description,
    mainEntityOfPage: canonical, image: article.image || undefined,
    datePublished: article.publishedAt || undefined,
    dateModified: article.updatedAt || undefined,
    inLanguage: article.language === 'en' ? 'en' : 'zh-CN',
    publisher: { '@type': 'Organization', name: article.language === 'en' ? 'Guoyi Springs' : '台州市路桥国益弹簧制造有限公司', url: 'https://guoyisprings.com' },
  });
  document.head.appendChild(schema);
  return () => {
    document.title = oldTitle;
    schema.remove();
    restorers.reverse().forEach(restore => restore());
  };
}
