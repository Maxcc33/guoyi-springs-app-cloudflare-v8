# 官网 AI 内容运营系统开发交付

已在 `feature/ai-content-operations` 完成代码修改和本地验收。官网原有 React / Pages Functions / 共享D1 / R2 架构保留。生产未部署，远程数据库未迁移；main等待管理员审核PR后处理。

仓库：https://github.com/Maxcc33/guoyi-springs-app-cloudflare-v8

开发基线：`26e0482fd61ee8ab6e62b76f5e4b9e92d2a2bc6c`。

## 实现的运营流程

后台新增 `/admin/ai-content` 和素材详情页。每批最多30份DOCX，逐份上传并显示进度、成功、重复、失败及解析警告。服务器按文件SHA256去重，保存原始文件、原文、解析结果和文件名。支持中文段落、表格和SEO标签；标题、分类、摘要、关键词、正文、配图及内链建议尽可能提取，未识别字段留空。

DOCX原件先AES-GCM加密再存入原R2桶。原文、管理员修改记录和AI输入输出快照保留。管理员通过鉴权接口下载原件；不以公开R2链接暴露原始Word。

AI文本与图片服务采用可配置OpenAI-compatible适配器，模型与密钥不默认写死。后台只能保存非密钥配置；密钥只在Cloudflare服务端设置。未配置时返回503并保存错误，手工编辑和图片上传仍可用。事实库仅接受管理员明确确认的内容，原文中的企业能力、认证和客户等信息提示人工核实。

人工审核由服务端状态和内容版本约束。只有当前版本通过审核才能排期或立即发布。审核后编辑、替换图片或撤回修改，会使旧审核失效并取消旧排期。旧新闻API无法直接编辑、删除或切换AI关联新闻的发布状态。手工新建新闻默认草稿；原手工新闻仍可人工管理。

独立Worker每5分钟检查已审核队列，数据库存UTC，后台显示北京时间。发布使用lease、条件SQL和D1 batch事务；重复和并发调用只产生一个news行。失败保留日志并指数重试，最多5次。已发布稿可撤回、编辑、重审并重发，沿用同一个news ID。

发布仍写原news，保留中英文和技术文章、公司动态、客户案例三分类。`.com` 与 `.cn` 仍通过同一Cloudflare新闻API读取。增加新闻SEO元数据和动态Cloudflare sitemap；没有承诺Google收录结果，也没有改造网站为SSR。

管理员认证去除默认密码兼容后门，真实校验旧SHA256/bcrypt，成功登录后渐进升级到带随机盐PBKDF2。JWT签名、UTF-8编码与管理员存在性检查增强，登录限流持久保存在原D1。

## 测试结果

验证日期：2026年12月20日。使用Node22.23.4、pnpm8.10.0、Vitest3.2.7、Wrangler4.176.0和本地Chromium。测试数据库为Node真实SQLite，执行现有0001和新增0002；R2使用内存替身，AI和邮件使用测试响应，没有生产写入。

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| `pnpm check` | 通过 | 108项自动测试通过；浏览器用例默认跳过，另行运行通过 |
| 认证单测 | 60项通过 | PBKDF2独立校验、旧SHA256/真实bcrypt、历史引导、JWT和限流 |
| 真实SQLite登录集成 | 3项通过 | 实际登录handler升级旧密码、持续登录、持久IP限流 |
| 后端单测 | 29项通过 | DOCX、加密原件、AI任务/图、审核、排期、并发/lease、失败重试和配置URL安全 |
| 运营集成 | 7项通过 | 30份导入、原文保留、两种Origin同news、旧API绕过拦截、撤回重发、失败回滚与上限后重试 |
| 原功能回归 | 9项通过 | 原新闻、三分类、产品读写管理、留言写库/限流、R2上传与鉴权 |
| 实际浏览器验收 | 1项通过 | Chromium操作真实UI，HTTP拦截调用真实Functions和SQLite，不伪造成功API |
| 前后端严格TypeScript | 通过 | `tsconfig.functions.json` 和前端app检查 |
| Vite生产构建 | 通过 | 输出 `frontend/dist` |
| Pages Functions编译 | 通过 | `artifacts/pages/index.js` 含 `/sitemap.xml` 路由 |
| 独立Worker dry-run | 通过 | 打包11.62KiB，同DB绑定，无实际部署 |
| `git diff --check` / 新增凭证模式扫描 | 通过 | 没有真实token、API Key、私钥或生产密码提交 |

浏览器流程涵盖30份Word导入、手工编辑、未配置AI的真实503错误、审核、UTC排期/取消、立即发布、撤回重审同ID重发、事实和非密钥配置保存，没有浏览器pageerror。浏览器用例需要另启动Vite与Chromium。

当前GitHub授权缺少workflows权限，首次推送被拒且没有更新远程分支。已将CI改为 `docs/ai-content-checks.yml.example` 可选模板，未启用GitHub Actions。管理员如需启用，可另行将模板放到 `.github/workflows/ai-content-checks.yml`；模板只执行 `pnpm check`，不部署。

本地重现：

```bash
pnpm install --frozen-lockfile
pnpm --dir frontend install --frozen-lockfile
pnpm check
# 在另一个终端运行 pnpm --dir frontend dev --host 127.0.0.1 --port 3000
RUN_BROWSER_TESTS=1 CHROMIUM_PATH=/usr/bin/chromium pnpm exec vitest run tests/admin-browser.test.ts
```

## 外部服务和上线验收

用户真实的30份Word文件尚未提供，导入测试均使用明确标注的合成DOCX。复杂Word合并样式、扫描图OCR、内嵌图自动提取和一文件多文章完整拆分不在本阶段；多标题会警告并要求拆分。

真实文本/图片API密钥未提供。服务商返回格式、模型可用性和成本要在测试环境验证。没有执行远程D1、真实Cloudflare Cron或实际生产账号迁移。

只读核查 `.cn` 首页为200，现有前端确实请求 `.com/api/cms/news` 和products。`.com` 对当前沙盒返回403，线上双域名连通性与国内无VPN环境须在部署后验收。本地测试已验证两种Origin读取同一条news及CORS，不把它表述为生产两站已上线。

## 管理员部署顺序

完整操作见 [部署步骤](AI_CONTENT_DEPLOYMENT.md)。生产执行顺序为：PR审核 → 独立测试环境验收 → 生产只读预检与备份 → 仅增量0002迁移 → 配置服务端密钥与实际AI模型 → 部署现有Pages → 部署独立Worker → 验证登录/双域名/真实AI/Cron → 后台开启排期调度。

原D1名称 `guoyi-messages`，ID `a5482efb-0aea-4f9a-bfe5-152e2b408716`；原R2 `guoyi-media` 不变。原KV、Resend、企业微信配置继续使用。0002新增登录限流表，必须先迁移后部署认证；不能重播带旧初始数据的0001。

必须配置原件永久加密Secret `CONTENT_SOURCE_ENCRYPTION_KEY`，32字节hex或base64。该密钥需要长期安全备份，直接轮换会使旧原件不可读。文本与图片Secret分别为 `AI_TEXT_API_KEY`、`AI_IMAGE_API_KEY`；base URL和model在环境变量或后台非密钥配置设置。保留原JWT Secret。

Worker名 `guoyi-ai-content-publisher`，Cron `*/5 * * * *`，默认后台调度关闭。周一、三、五09:00为可调建议，每篇仍需人工审核和明确排期，不自动选题或自动放行。仅部署Worker不会自动发布。

## 修改文件清单

| 模块 | 文件 |
| --- | --- |
| 增量数据库 | `migrations/0002_ai_content_operations.sql` |
| 内容后端核心 | `functions/_shared/ai-content.ts`、`ai-content-api.ts`、`ai-content-docx.ts`、`ai-content-ai.ts`、`ai-content-publisher.ts` |
| 后台接口路由 | `functions/api/admin/ai-content/index.ts`、`[[path]].ts` |
| 管理员认证 | `functions/_shared/auth.ts`、`functions/api/admin/login.ts`、`password.ts` |
| 新闻与上传兼容 | `functions/api/cms/news.ts`、`functions/api/cms/news/[id].ts`、`functions/api/admin/upload.ts` |
| 留言SDK类型修正 | `functions/api/messages.ts`（仅Resend `replyTo`字段修正） |
| 运营后台页面 | `frontend/src/pages/admin/AIContent.tsx`、`AIContentEdit.tsx`、`AIContentSettings.tsx` |
| 前端API | `frontend/src/lib/aiContentApi.ts`、`adminApi.ts` |
| 后台入口与旧新闻 | `frontend/src/App.tsx`、`frontend/src/pages/admin/Layout.tsx`、`NewsList.tsx`、`NewsEdit.tsx` |
| 新闻SEO | `frontend/src/lib/articleMeta.ts`、`frontend/src/pages/News.tsx`、`NewsDetail.tsx`、`functions/sitemap.xml.ts` |
| 基线类型错误最小修复 | `frontend/src/pages/Contact.tsx`（重复导入）、`frontend/src/components/ui/calendar.tsx`（DayPicker9组件类型） |
| 独立Worker | `workers/ai-content-publisher/src/index.ts`、`wrangler.toml`、`package.json`、`tsconfig.json` |
| 测试 | `tests/auth.test.ts`、`auth-integration.test.ts`、`ai-content-backend.test.ts`、`operations-integration.test.ts`、`legacy-regression.test.ts`、`admin-browser.test.ts`、`helpers/sqlite-d1.ts` |
| 构建/CI模板/配置 | 根 `package.json`、`pnpm-lock.yaml`、`tsconfig.functions.json`、`vitest.config.ts`、`wrangler.toml`、`.dev.vars.example`、`.gitignore`、`docs/ai-content-checks.yml.example` |
| 审查/部署资料 | `docs/AI_CONTENT_IMPLEMENTATION.md`、`AI_CONTENT_BACKEND.md`、`ADMIN_AUTH_MIGRATION.md`、`AI_CONTENT_PREFLIGHT.md`、`AI_CONTENT_DEPLOYMENT.md`、`AI_CONTENT_EVIDENCE.md`、本文件 |

未修改原0001迁移、产品管理代码、企业微信集成或生产绑定ID。构建产物、测试截图、日志、实际Secret文件均被gitignore排除。

## 相关技术资料

[开发前审查与方案](AI_CONTENT_IMPLEMENTATION.md) · [后端接口和数据说明](AI_CONTENT_BACKEND.md) · [认证迁移预检](ADMIN_AUTH_MIGRATION.md) · [生产只读预检](AI_CONTENT_PREFLIGHT.md) · [部署步骤](AI_CONTENT_DEPLOYMENT.md) · [官方事务依据与域名证据](AI_CONTENT_EVIDENCE.md)

## 最终只读审查与修复

独立审查发现人工重试会受旧失败排期影响、AI中断后UI缺恢复入口、服务base URL可携带查询型凭据三处缺陷。提交前进行针对性修复和回归验证，不把“已有测试通过”作为跳过审查问题的理由。

配置后端拒绝查询参数和片段，读取历史/环境地址时失效关闭，且不回显原地址；保留签名图片下载URL能力。后台增加确认后取消旧AI任务、恢复人工编辑的按钮，使用原有版本和任务token守卫，不自动放行审核。

人工重试修复后，仅最新同版本排期可以使工作稿变为failed。迟到旧执行器要先通过running状态和lease_token守卫才能记录失败，不影响新排期。新增真实SQLite回归验证连续5次失败后的人工retry→Cron成功，以及第五次lease到期→retry→旧执行器迟到失败→新排期成功；都保留原历史且只产生一条news。

浏览器新增实际恢复按钮验收：从模拟中断的processing持久状态确认取消旧任务，version递增、旧token失效、任务cancelled、审核清除、编辑恢复，保存后仍需重审。原产品管理补充实际鉴权新建、编辑、发布及仅删除本地新建测试产品的回归，原始产品记录保持不变。合成DOCX固定ZIP元数据，避免生成时间差导致去重测试偶发不一致。
