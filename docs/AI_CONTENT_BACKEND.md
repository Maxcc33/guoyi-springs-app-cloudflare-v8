# AI 内容后端实现说明

## 范围与入口

工作稿为 `ai_contents`，公开发布仍使用原有 `news`。增量迁移为 `migrations/0002_ai_content_operations.sql`，不删除核心表、不重播旧种子。迁移新增 `news.ai_content_id`（nullable，非空值唯一索引）、`seo_title`、`seo_description`、`keywords`、`published_at`。不对生产数据库执行迁移、不部署、不调用真实 AI。

Pages 路由入口为 `functions/api/admin/ai-content/index.ts` 和 `[[path]].ts`。全量契约实现集中在 `functions/_shared/ai-content-api.ts`，所有接口为 `/api/admin/ai-content` 前缀，复用已有 JWT 管理员鉴权与 OPTIONS CORS。详情保留 `{content,source,tasks,reviews,schedules,logs,images}`；工作稿正文为纯文本、数组字段为 JSON 字符串，发布转 JSON 段落数组。DELETE 必须附 `{version}`，软归档。图片附加只接受现有 `/api/admin/upload` 返回的 R2 图片 URL/key，附图同时选择封面、内容版本递增并失效旧审核。

## 源文件必须配置专用加密密钥

原图片 R2 桶有公共域名，所以前缀或随机键不是私有权限边界。原始 DOCX 明文 hash 用 SHA-256 去重，存 R2 前以 AES-256-GCM 加密，随机 12-byte nonce，与认证 tag 一并保存。对象为 `application/octet-stream`，键为 `ai-content/sources/<plaintext-hash>.enc`。数据库保留原文与表格单元格解析；detail 不回显 R2 key。管理员必须经 `/sources/:id` 鉴权下载，服务器解密后输出附件且 `private,no-store`。

**Pages Secret：`CONTENT_SOURCE_ENCRYPTION_KEY`，32 字节 hex（64 hex 字符）或 base64。** 缺少或格式不正确返回503，绝不明文上传。该密钥与 `ADMIN_JWT_SECRET` 独立，不允许用 JWT 密钥作为长期加密密钥。须安全备份并长期保留；直接轮换后旧文件不可解密。当前仅支持一个持久密钥，真正轮换需要另实现版本化 keyring 及重加密迁移。API 不保存或回显密钥。

DOCX 输入限制10MB，`word/document.xml` 解压后16MB；仅解压正文 XML，拒绝 DTD/ENTITY。支持段落、表格行/单元格与中文文本，保存原始 DOCX 用于复杂版式核验。不支持图片扫描 OCR、嵌入图片自动提取或完整 Word 样式/合并单元格渲染，均不会把未识别字段伪装为已确认数据。

## AI 服务与事实

服务器 Secret：`AI_TEXT_API_KEY`、`AI_IMAGE_API_KEY`。非密钥 env：`AI_TEXT_BASE_URL`、`AI_TEXT_MODEL`、`AI_IMAGE_BASE_URL`、`AI_IMAGE_MODEL`。管理员 config API 可保存同类非密钥值；数据库值优先于 env。不默认任何模型、密钥或地址。火山根地址为 `https://ark.cn-beijing.volces.com/api/v3`，追加路径为 `<base>/chat/completions` 与 `<base>/images/generations`；实际后台步骤见 `ARK_TEXT_IMAGE_SETUP.md`。未配置返回503并记录任务错误，不影响手工导入/编辑/审核/上传。

任务保存原文、工作稿、管理员确认事实作为 `input_snapshot`，成功保存 AI 原输出为 `output_snapshot`，错误无密钥回显。AI 输出只形成 draft，不会自行审核发布。AI 图片支持 base64 或 HTTPS URL，检查真实图片格式和5MB限制，真实保存到现有 R2 `cms/ai-content/...` 并形成图片关联。只使用管理员 `confirmed:true` 的事实，不自动把历史文案当事实。

config 的 `schedule` 保存运营时间偏好与 Cron 开关，默认 disabled。`runPublisher` 只有 enabled=true 才执行已审核已排期任务；暂停时跳过。人工 `publish_now` 不受开关影响。本轮所有真正排期仍须人工逐稿审核并明确调用 `schedule`，启用开关不会自动审核、选题或排期。

## 发布 Worker 与并发

独立 Worker：`workers/ai-content-publisher`，同 `guoyi-messages` DB，Cron `*/5 * * * *`。没有公开 HTTP 发布接口（fetch 始终404），不需要 AI/R2 Secrets。`publish_now` 复用同一 publisher 核心。

发布前条件锁取得 lease_token，120秒 lease，attempts 递增；检查 status=scheduled、版本与排期版本一致、reviewed_version=version、reviewed_by 非空。D1 batch 事务内再次检查审核、版本、lease、排期；事务内插入 news、回写工作稿、完成排期与日志。news 的唯一 AI 来源索引保证重复或并发调用只插入一条。编辑/取消排期使守卫失效，旧任务输出有 version + operation_token 双重检查，不覆盖新内容。

失败指数退避1、2、4、8分钟，最高5次，最终 failed 可人工 retry。过期 lease 可重领，达到上限的已过期任务终止。UTC ISO 存储，前端按 Asia/Shanghai 展示。批次每次处理最多20条，后续 Cron 继续。

## 旧新闻接口守卫

原有 news GET 应返回 `ai_content_id`，SEO 字段与 published_at。对所有旧 PUT/DELETE：读取新闻行后，若 `row.ai_content_id != null`，返回409并引导到运营中心，不允许旧编辑器绕过审核；也不要允许旧 POST/PUT 自行填写 `ai_content_id`。可复用 `functions/_shared/ai-content.ts` 的 `isAIManagedNews(db, newsId)`；SQL 为 `SELECT id FROM news WHERE id=? AND ai_content_id IS NOT NULL`。普通手写新闻默认 unpublished（父代理负责）。已发布 AI 新闻须先通过 `action: withdraw`（附当前 version）事务将 news.published=0 并将工作稿转 draft、版本+1、失效审核。之后可编辑、重新提交审核与排期/发布；保留 news_id，同一 ai_content_id 使用有守卫的 UPSERT 更新同一 news 行，审核与日志不删除。旧新闻管理永远不允许直接编辑或删除该 AI 新闻。

## 本地验证接口

新增 `tests/ai-content-backend.test.ts`，使用真实 Node SQLite 执行0001 + 0002及全部发布 SQL，模拟 D1 batch 事务与内存 R2；AI fetch 全部 mock，无真实服务调用。测试覆盖 DOCX段落/表格、源文件加密/鉴权下载/hash去重、缺配置503、审核、编辑失效/取消、AI日志与图片R2、事实/config、事务失败重试、并发唯一发布、取消与lease恢复。

运行：`pnpm exec vitest run tests/ai-content-backend.test.ts`。类型检查可使用根 server tsconfig；Worker dry-run 为 `pnpm exec wrangler deploy --dry-run --config workers/ai-content-publisher/wrangler.toml`（仅打包，不部署）。根依赖由父代理维护：fflate、fast-xml-parser、@cloudflare/workers-types、vitest、wrangler、typescript。Worker 独立 package 不改根 package。

本地 SQLite 不代表远程 D1 或已部署 Cloudflare 验证；真实30份DOCX、服务商响应兼容、生产绑定与密钥、远程迁移、线上 Cron 均需授权后验证。

## 最后补充

DOCX支持标题/文章标题、文章分类/分类、摘要、SEO标题/SEO描述、关键词、正文/文章正文及英文对应标识，也支持两列表格元数据。导入直接填写识别到的工作稿字段，不需要AI；明确正文标识之外的计划说明只保留source原文。多标题文件仅导入第一篇并warnings，需拆分逐文件导入。无法识别正文时使用标题后的未标识段落并warnings。分类仅允许技术文章、公司动态、客户案例或导入时空；提交审核须非空合法分类，英文分类由中文自动生成。config 返回 source_configured 与 r2_configured 布尔值，不返回密钥。0002 同时新增 admin_login_attempts，兼容独立认证升级。

## 本次最终验证

`tests/ai-content-backend.test.ts` 29项通过，`tests/operations-integration.test.ts` 7项通过。严格 `tsc --noEmit -p tsconfig.functions.json` 通过；独立 Worker `wrangler deploy --dry-run` 成功。所有源文件为明确标注的合成测试文件，所有 AI 响应 mock，没有远程数据库操作、真实 AI 调用或部署。

前端补充动作：已发布状态提供“撤回后编辑”按钮，调用 POST `/:id/action` `{action:'withdraw',version}`。成功后刷新详情，版本会+1，status=draft，reviewed_version=null，news_id 保留。之后保存编辑、重新提交审核、approve 与 publish_now/schedule；旧新闻公开内容在整个编辑/重审期间 published=0，重新发布保留同一 news ID。AIAction 类型需新增 withdraw（仅扩展，不改变已约定 action）。

## 最终审查修复

发布失败回写只针对最新同版本排期，人工retry保留旧失败历史不会再次取消新排期。catch在清空lease之前校验当前running与lease_token，迟到旧执行器不影响重试后新排期。新增达到5次上限及第五次lease中断恢复后的人工retry→Cron成功回归。

AI服务根地址使用独立 `publicBaseURL` 校验，不接受query/fragment；`readConfig` 对历史数据库或环境中无效地址返回空值，不反射查询型凭据。签名图片下载继续使用 `publicHTTPS`，允许必要的签名query。后台processing恢复通过现有PUT编辑取消任务并失效旧token，不增加未经审核发布路径。
