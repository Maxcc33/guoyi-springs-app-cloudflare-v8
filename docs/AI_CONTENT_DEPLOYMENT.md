# AI 内容运营中心部署步骤

本分支只交付代码和 PR，没有合并 main、没有上线、没有执行远程数据库迁移。请先审核 PR，并在独立测试环境验证后再操作生产。生产沿用现有 D1 与 R2，不创建第二套文章数据库。

## 1. 先核对与备份

核对当前 Pages 的 DB 绑定是 `guoyi-messages`（ID `a5482efb-0aea-4f9a-bfe5-152e2b408716`），R2 绑定为 `guoyi-media`。保留现有 KV `form-submit-limit`、Resend 和企业微信配置。只读检查见 `AI_CONTENT_PREFLIGHT.md`。

在 PR 获批后、迁移之前，从 Cloudflare 控制台备份数据库，或在有权限的本地环境导出：

```bash
pnpm exec wrangler d1 export guoyi-messages --remote --output /安全的本地目录/guoyi-before-ai.sql
```

备份可能包含客户留言，不上传到 GitHub 或公开聊天。核对 `PRAGMA table_info(news)` 与现有表清单，确认尚未执行本次0002。

## 2. 执行增量迁移

新增迁移：`migrations/0002_ai_content_operations.sql`。它新增素材、任务、审核、排期、日志、图片、事实与配置表，并给原 news 添加关联和SEO列。没有删除或重建 news、products、messages、admins，也不插入宣传内容。

如果数据库此前由控制台手工建表、未使用 Wrangler migrations 跟踪，**不要直接运行 migrations apply 把0001重复执行**。确认0002没有执行过后，仅执行：

```bash
pnpm exec wrangler d1 execute guoyi-messages --remote --file migrations/0002_ai_content_operations.sql
```

如果管理员已正确记录0001 migration history，可以使用原有 migration 管理流程。0002含 ALTER TABLE，重复执行会报重复列/表；不可直接反复重跑。迁移报错时先检查实际schema和备份，不删除表重来。

迁移必须早于新版 Pages 部署。新增 `admin_login_attempts` 表用于登录限流，漏迁移会让新版登录返回503。管理员认证兼容方案见 `ADMIN_AUTH_MIGRATION.md`；真实SHA256或bcrypt密码会在成功登录后升级，不要求重置现有已知密码。仅剩历史未知初始化哈希的账号需要在部署前配置明确引导或按授权恢复，不能靠内置默认密码。

## 3. 配置 Pages 服务端环境

所有密钥在 Cloudflare Pages 的服务端 Secrets 中设置，不放在 GitHub、前端代码、`[vars]` 或 `VITE_*`。

| 配置 | 类型 | 用途 |
| --- | --- | --- |
| DB | D1绑定 | 继续使用现有共享数据库 |
| R2 | R2绑定 | 继续使用现有媒体桶 |
| ADMIN_JWT_SECRET | Secret | 保留现有签名密钥，不因本次升级随意轮换 |
| R2_PUBLIC_URL | 非密钥环境变量 | 现有媒体桶的HTTPS公开地址 |
| CONTENT_SOURCE_ENCRYPTION_KEY | Secret | DOCX原件持久AES-GCM加密，32字节，hex或base64编码 |
| AI_TEXT_API_KEY | Secret，可暂不设置 | 火山文字整理与翻译服务密钥 |
| AI_TEXT_BASE_URL | 非密钥变量或后台配置 | 文本服务API根地址，火山使用 `https://ark.cn-beijing.volces.com/api/v3` |
| AI_TEXT_MODEL | 非密钥变量或后台配置 | 服务商实际支持的模型ID |
| AI_IMAGE_API_KEY | 独立Secret，可暂不设置 | 火山 Seedream 图片生成服务密钥 |
| AI_IMAGE_BASE_URL | 非密钥变量或后台配置 | 图片服务API根地址 |
| AI_IMAGE_MODEL | 非密钥变量或后台配置 | 服务商实际支持的图片模型ID |
| ADMIN_LEGACY_BOOTSTRAP_HASH | 可选Secret | 仅特定历史初始化账号显式迁移 |

本地生成32字节原件加密密钥：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

将输出存入安全密码管理器和 Pages Secret，不发到聊天或提交仓库。此密钥要长期保留，直接轮换会使旧原件无法解密；本阶段没有自动keyring或重加密功能。

没有配置原件加密密钥时，Word导入返回503，绝不明文存入公开桶。没有配置文本/图片服务时，AI调用返回503并保存错误，仍可手工编辑、审核和上传图片。模型不默认写死。网站部署后不能自动使用 Manus 当前会话的临时凭证。

## 4. 构建与 Pages 部署

保留当前已能发现仓库根 `functions/` 的 Pages 工程设置。不要新建网站工程或把根目录改成看不到Functions的目录。若当前工程从仓库根构建，可以使用：

```bash
pnpm install --frozen-lockfile
pnpm --dir frontend install --frozen-lockfile
pnpm build
```

输出目录仍为 `frontend/dist`。CI/本地验证使用 Node22、pnpm8.10.0；检查云构建 Node 版本，新增开发工具要求现代Node。根依赖包含DOCX解析与bcryptjs，不能只安装frontend依赖而漏掉Functions所需包。

保留 `.com` 原API base配置。腾讯云 `.cn` 的前端 `VITE_API_BASE_URL` 保持 `https://guoyisprings.com`，该变量要在构建前设置。`.cn` 不部署第二套文章API或D1，仍读取同一套 `.com/api/cms/news`。两个站点部署同一前端版本可得到相同后台功能；生产管理员建议使用 `.com/admin`。

Cloudflare分支预览可能自动构建。预览必须使用测试资源，不在绑定生产D1的预览里做导入或发布试验。

## 5. 部署独立定时发布 Worker

审核及测试通过后，由管理员执行：

```bash
pnpm exec wrangler deploy --config workers/ai-content-publisher/wrangler.toml
```

Worker 名称：`guoyi-ai-content-publisher`。仅需要绑定同一个DB，不需要AI或R2密钥。不要更换配置中的生产database_id。开发者本次只执行了 `--dry-run`，没有执行上面的部署命令。

配置中的 Cron 是 `*/5 * * * *`，每5分钟检查队列，不是每5分钟发一篇。管理员在后台为每篇已审核文章设置北京时间，服务器以UTC存储。Cron时区不会改变这一逻辑。正常情况下文章会在目标时间后的下一次检查发布，约有0—5分钟调度延迟，平台执行/重试可能产生额外延迟。

后台“启用排期发布调度”默认关闭。部署Worker后，确认测试通过再打开此开关。关闭时Cron不发布已排期文章；已审核稿仍可由管理员点击“立即发布”。每周一、三、五09:00只是初始建议，后台可以修改周几和时间；系统不会自动审核、自动选题或自动为未排期稿排期。

## 6. 首次运营流程

1. 在 `/admin/ai-content` 录入并确认真实企业事实。不要直接把旧网站宣传当作事实。
2. 一批选择最多30个DOCX，等待每份上传/解析结果；成功、重复和失败分别显示。
3. 检查正文、SEO、分类及原始文件。未识别字段留空并显示警告，管理员补齐。
4. 选择AI整理或手工编辑；生成/上传图片并保存。AI结果仍是草稿。
5. 提交审核，人工核对全文、企业事实和图片，明确确认全部警告后通过。
6. 设置北京时间排期，并开启Cron调度；或人工立即发布已审核稿。
7. 查看发布日志与 `.com` / `.cn` 同一新闻ID。失败会重试并记录原因，最多5次后由管理员处理。

已发布稿要修改时，先“撤回修改”，两站暂时下架；编辑后重新审核并发布。保留同一news ID，不创建第二篇重复新闻。旧新闻编辑器不会允许直接绕过此流程。

## 7. 上线验证与暂停

先用无敏感内容的测试文件验证原件下载、未审核拦截、审核后编辑失效、取消排期、并发/重复发布、撤回重发同ID。双域名连通性、真实AI服务响应与真正Cron执行须由管理员在部署后检查。当前沙盒 `.com` 读取返回403，不能代替无VPN国内访问测试。

暂停发布：后台关闭调度开关；必要时在Cloudflare停用Worker Cron，但不删数据。保留0002新增表列，前端可回退；不要回退到带默认密码兼容后门的旧认证代码，旧认证也不识别已升级的PBKDF2密码。数据库回滚只能按备份和明确授权处理。

## AI 中断恢复与服务地址要求

若AI请求中断后素材长期显示processing，管理员可点击“取消旧AI任务并恢复人工编辑”，确认后旧任务取消、内容转草稿并增版本。晚到的AI输出不会覆盖新工作稿，后续需重新提交人工审核。

AI服务base URL只能包含HTTPS域名和根路径，不接受用户名、密码、查询参数或片段；例如使用 `https://api.example.com/v1`，密钥只能存入对应Secret。历史或环境地址含查询型凭据时，后台返回空地址且服务显示未配置，不回显原值，需要管理员修正配置。服务商返回的签名图片下载URL仍可保留查询参数，不受base URL限制。
