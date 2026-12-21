# 生产部署前核查

本分支没有连接或更改线上 D1，没有部署 Pages 或 Worker。以下命令交由管理员在已登录的 Cloudflare 环境执行。`--remote` 查询仅用于核查，任何写入须在 PR 审核后单独进行。

## 现有数据库

绑定应保持 `DB` → `guoyi-messages` → `a5482efb-0aea-4f9a-bfe5-152e2b408716`。先从控制台核对这确实是当前 Pages 使用的数据库，不新建数据库替代。

```bash
pnpm exec wrangler d1 execute guoyi-messages --remote --command "PRAGMA table_info(news);"
pnpm exec wrangler d1 execute guoyi-messages --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"
pnpm exec wrangler d1 execute guoyi-messages --remote --command "SELECT COUNT(*) AS news_count FROM news; SELECT COUNT(*) AS products_count FROM products; SELECT COUNT(*) AS messages_count FROM messages;"
pnpm exec wrangler d1 execute guoyi-messages --remote --command "SELECT id, username, CASE WHEN password_hash LIKE 'pbkdf2%' THEN 'pbkdf2' WHEN substr(password_hash,1,2)=char(36)||'2' THEN 'bcrypt' ELSE 'legacy-or-other' END AS hash_type FROM admins;"
```

不输出完整密码哈希到聊天、截图或公开日志。不要重跑带初始数据的 `0001_cms_tables.sql`；已有迁移历史的数据库使用 migration tracking，历史手工建表的数据库只执行本次新增迁移。执行前备份并核对新增列是否已存在，避免重复 ALTER。

## 两个域名

本次只读检查中，`.cn` 首页返回200，其前端资源调用 `https://guoyisprings.com/api/cms/news` 与 products；`.cn/api/cms/news` 返回SPA HTML。`.com` 当前对沙盒检查返回403，所以不能把本地 CORS 测试当作线上连通性验收。

管理员应核对：

- Cloudflare Pages `VITE_API_BASE_URL` 可以为空以使用同域 API，或保持现有有效设置。
- 腾讯云 Pages `VITE_API_BASE_URL` 应保持 `https://guoyisprings.com`，重新构建才会更改已编译的前端。
- 不把服务端 AI 密钥放到任何 `VITE_*` 变量中。
- 不替换现有 KV `form-submit-limit`、Resend、企业微信、D1、R2 绑定或密钥。
- `.com` API 允许 `.cn` 和双方 www 域名，生产防火墙允许浏览器 API 请求。
- 分支预览环境使用独立测试 D1/R2 与测试密钥，不能绑定生产 D1 后在预览里测试发布。

## 上线验收

用无敏感资料的测试 DOCX 导入一篇文章。确认原文保存、AI未配置时错误提示、图片手动上传、提交审核、通过审核、排期、Cron发布和公开news展示。再在同一API读取 `.com` 与 `.cn`，核对文章ID一致。旧新闻、产品和留言另做回归，企业微信/邮件使用标明测试的留言。

确认未经审核不能排期，审核后修改必须重审。先在测试环境验证，再决定是否启用生产 Cron。本文不代表生产迁移或上线已经执行。
