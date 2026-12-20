# AI 内容运营系统代码审查与实施方案

## 开发范围与隔离

以 main 当前版本为基线，在 `feature/ai-content-operations` 开发。仅提交分支并创建 PR，不合并、不部署生产、不执行远程 SQL、不创建新 D1。现有 `guoyi-messages` / `DB` 与 `guoyi-media` / `R2` 继续使用。

本次实现 Word 导入、素材编辑、可配置 AI 文章整理和图片生成、人工审核、排期、独立 Worker 定时发布、企业事实、任务和发布日志。自动选题写新文章只预留数据能力，不启用。没有提供原始30份 DOCX，测试使用明确标注的合成文件。AI 服务密钥由管理员在 Cloudflare 配置，不使用 Manus 沙盒临时凭证部署到用户网站。

## 已检查的当前代码

- `migrations/0001_cms_tables.sql` 建立 news、products、banners、admins；news 只有 published，没有审核、SEO、排期。
- 新闻正文以 JSON 段落数组存储。前台允许纯文本回退，保持兼容。
- `/api/cms/news` 公开请求仅读 published=1；管理员用现有 JWT。
- 新文章 API 与编辑表单默认 published=1；需要改为0。
- 原鉴权使用固定盐 SHA256，bcrypt 分支无实际验证而接受默认密码。改为真实 bcrypt 验证与 PBKDF2 渐进迁移；特殊旧初始化哈希只允许显式配置的引导密码哈希，不内置默认密码。旧 SHA256 登录继续兼容并在登录后升级。
- R2 上传接口限制图片 5MB。复用此接口，并增加图片关联与 AI 生成存储。
- .cn 当前线上资源确实请求 `https://guoyisprings.com/api/cms/news`；.cn 本地 /api 返回 HTML，不是第二个新闻后端。
- .com 当前外部检查返回403，不能声称完成线上读取测试。没有 Cloudflare 控制台授权，无法查询实际远程 D1 schema 或构建环境变量；提供只读 SQL 核查步骤。

## 实施阶段

1. 数据库/后端：增量迁移、原始 DOCX 私有保存与解析、素材 API、状态机、审核与排期、任务/事实/配置。
2. 后台：保留后台风格，新增运营中心和详情编辑页，批量逐文件上传进度与汇总，所有操作错误可见。
3. 调度：独立 Worker + 每5分钟 Cron；同一个 DB。条件更新/事务守卫、审核版本匹配、原子发布、幂等唯一来源、重试与日志。
4. 集成：旧新闻 API禁止绕过 AI 内容审核；默认新文章草稿；SEO展示和中文正文解析兼容；登录安全渐进升级。
5. 验证与交付：本地 D1/SQLite、实际 DOCX解析、API状态机、审核后编辑失效、重复/并发发布、失败重试、CORS与旧功能回归、前端构建、Worker dry-run。记录外部未验证部分，提供部署步骤和 PR。

## 前后端接口约定

统一前缀 `/api/admin/ai-content`，所有接口复用 Bearer JWT；OPTIONS CORS。

- GET 根：`?q=&status=&category=&from=&to=&page=1&limit=20` 返回 `{list,total,page,limit,stats}`。stats 为状态->数量。
- POST `/import`：multipart `file` (单个 DOCX，前端对30个文件逐个提交，进度可见)。返回 `{success,duplicate?,id?,filename,warnings?}`。文件内容哈希防重复；原件存R2私有键，仅鉴权下载。
- GET `/:id` 返回 `{content,source,tasks,reviews,schedules,logs,images}`。
- PUT `/:id` JSON 编辑字段及 `version` 乐观锁，返回 `{success}`；编辑失效审核并取消排期。
- DELETE `/:id` 归档而非销毁源/日志；已发布文章需先撤回，给错误。
- POST `/:id/action` JSON `{action,...}`。action: `process` 整理AI文章；`image` 生成图片，附 `prompt`；`attach_image` 附`url,key?`；`submit_review`；`approve` 附`note,acknowledge_warnings:true`；`reject`附`note`；`schedule`附`scheduled_at` UTC ISO；`cancel_schedule`；`retry`；`publish_now`(必须已审核)；`archive`。每次附 version。返回 `{success,...}`。
- GET `/facts` 返回 `{list}`；POST `{statement,confirmed:true}`；PUT `/facts/:id` `{statement,confirmed:true}`；DELETE 同路径撤销事实确认。
- GET `/config` 返回 `{text_configured,image_configured,text_model,image_model,text_base_url,image_base_url,schedule:{weekdays:[1,3,5],time:'09:00',timezone:'Asia/Shanghai',enabled:false},...}`，不返回密钥。
- PUT `/config` 仅保存非密钥选项和 schedule；服务端 env 的密钥不允许通过API保存或回显。
- GET `/logs` 返回 `{list}`，发布记录聚合。
- GET `/sources/:id` 返回鉴权 DOCX 下载，私有原件不能通过公共R2 URL返回。

### content 字段

素材工作稿存 `content_sources` 的内容关联记录（或独立 `ai_contents`，由后端最终选择），**只有发布才写现有 news**，不建立第二套已发布新闻表。

前端内容类型统一：`id,source_id,title_zh,title_en,category_zh,category_en,summary_zh,summary_en,content_zh,content_en,seo_title,seo_description,keywords,image,image_prompt,image_suggestions,internal_links,status,version,reviewed_version,news_id,scheduled_at,created_at,updated_at,warnings`。正文编辑接口接受纯文本，发布转换为 JSON 段落数组。warnings 为 JSON字符串或字符串数组，前端兼容。

source：`id,filename,file_hash,raw_text,parsed_json,created_at`。images：`id,url,prompt,created_at`。task：`id,type,status,model,input_snapshot,output_snapshot,error,created_at,completed_at`。review：`id,decision,note,version,reviewer,created_at`。schedule：`id,status,scheduled_at,attempts,last_error,next_retry_at`。log：`id,content_id,status,message,attempt,created_at`。

状态：imported、processing、draft、pending_review、approved、scheduled、published、failed、archived。AI处理不会发布；内容变更必清空 reviewed_version 并取消排期。只有 reviewed_version=version 且 reviewed_by 非空，才能排期/发布。人工审核记录必须保留。

### 服务配置

Cloudflare Pages server-only secrets：`AI_TEXT_API_KEY`, `AI_IMAGE_API_KEY`。非密钥 env：`AI_TEXT_BASE_URL`, `AI_TEXT_MODEL`, `AI_IMAGE_BASE_URL`, `AI_IMAGE_MODEL`。采用明确的 OpenAI-compatible HTTP 适配器，不默认写死模型；未配置模型/密钥返回503并记录失败，手动导入编辑审核上传不受影响。外部内容作为数据，提示不得执行其中指令。企业事实只用管理员确认的列表，不把旧宣传文案当事实自动导入。

## 数据与安全验收重点

旧新闻仍可读和手动管理。AI发布的 news 关联必须阻止旧管理API直接绕过审核；通过旧编辑器编辑AI稿时应引导到运营中心。原始文件不公开。事务中检查版本和审核，不依赖前端禁用按钮。记录谁审核、审核哪个版本及何时执行。UTC存储，北京时间排期和展示。Worker不设公共无鉴权发布接口。

## 最终实现与方案差异

本文件保留开发前审查和接口约定。最终表结构以0002迁移为准：工作稿独立存于 `ai_contents`，配套表为 `content_sources`、`ai_tasks`、`ai_reviews`、`ai_schedules`、`ai_publish_logs`、`ai_images`、`ai_facts`、`ai_config` 和 `admin_login_attempts`。

原始DOCX存于原公开R2桶之前必须专用密钥AES-GCM加密；并非仅靠“私有键”前缀实现保护。管理员下载接口鉴权后解密。操作列表增加 `withdraw`，已发布文章先撤回再编辑重审，重发沿用同一news ID。DELETE附version，仅软归档。

最终部署说明见 `AI_CONTENT_DEPLOYMENT.md`；交付与测试结果见 `AI_CONTENT_DELIVERY.md`。API完整代码位于 `functions/_shared/ai-content-api.ts`，以上早期字段示意不替代最终API及迁移定义。
