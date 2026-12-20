# 架构核查依据

## Cloudflare D1 batch

来源：https://developers.cloudflare.com/d1/worker-api/d1-database/

本次读取的官方文档说明：`D1Database.batch()` 按顺序在同一 SQLite 事务内执行全部语句。任一语句失败或提交失败，整个 batch 不生效。不能在 batch 内包含 BEGIN/COMMIT 等事务控制语句。UPDATE 未匹配任何行仍算成功，因此每条依赖写入都需要 SQL 条件守卫，不能只依赖首个 UPDATE 是否命中。

本项目发布核心使用 batch 和审核版本、状态、lease 条件，原子更新原有 news、工作稿、排期与日志。此文档是设计依据，不是远程运行成功证明。

## 仓库与域名

当前基线 Git commit：`26e0482fd61ee8ab6e62b76f5e4b9e92d2a2bc6c`。
GitHub仓库：https://github.com/Maxcc33/guoyi-springs-app-cloudflare-v8
目标分支：feature/ai-content-operations，main没有修改。

本次只读检查 `.cn`：首页HTTP200；主资源 `/assets/index-1a_qOtEr.js` 中新闻请求为 `https://guoyisprings.com/api/cms/news?limit=100`，产品请求为 `https://guoyisprings.com/api/cms/products`。`.cn/api/cms/news?limit=1` 返回HTML，因此不作为独立文章API。

`.com` 首页与新闻API对当前沙盒外部读取返回HTTP403。生产D1实际schema、控制台绑定/环境变量与Firewall需要管理员预检，不声称已完成线上双域名读取。
