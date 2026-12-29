# 国益弹簧：火山文字与图片 API 配置和验收

本轮完善文章整理、英文翻译和单张文章配图。后台增加火山文字与图片的组合预设，并区分密钥、模型、地址等缺项。生成结果继续保存到现有 D1 和 R2，只有当前版本通过人工审核后才能发布。

本轮采用独立分支 `feat/ark-text-image-completion`，以 PR 交付。PR #7 的 Seedream 图片适配和 PR #8 的关闭深度思考已合并，无需重复合并。本文不要求新增 SQL、重建数据库或更换原件加密密钥。

## 官方指南与现有项目的接法

火山快速开始使用 Responses API 展示新项目的文字调用，也明确将 Chat API 推荐给存量业务。本站保留已经实现的 `/chat/completions`，继续使用 JSON 输出和既有文章字段，不为更换接口而改写审核、发布或数据库结构。

Cloudflare Pages Functions 直接通过 HTTPS `fetch` 调用，不需要安装 Python、Go 或 Java SDK。官方示例中的 `ARK_API_KEY` 是示例环境变量名称；本站继续分别读取服务端的 `AI_TEXT_API_KEY` 和 `AI_IMAGE_API_KEY`。

| 用途 | 模型预设 | 最终接口 | 输出处理 |
| --- | --- | --- | --- |
| 整理文章与摘要 | `doubao-seed-2-2-turbo-261215` | `/api/v3/chat/completions` | 校验 JSON 字段，保存中英文工作稿 |
| 单独翻译英文 | 同一个文字模型 | `/api/v3/chat/completions` | 只替换英文标题、摘要和正文 |
| 文章封面图片 | `doubao-seedream-5-5-261028` | `/api/v3/images/generations` | 下载真实图片，校验后入 R2 和图片库 |

文字请求关闭深度思考。图片请求不发送文字思考参数，不发送 OpenAI 的 `n`、`quality` 或 `output_compression`。管理员也可以使用账号已开通的对应 `ep-...` 推理接入点 ID，预设不会判断账号权限。

## 先开通模型，再配置两个服务端密钥

在火山方舟控制台切换到实际使用的项目，创建新的 API Key，并开通文字与 Seedream 图片模型。若一个 Key 同时有两类模型权限，可以分别填入两个 Secret；权限不同则使用各自的 Key。

聊天或截图中暴露的 API Key 应撤销，重新创建。不要将新密钥发到聊天、放进 GitHub 或粘贴到后台地址框。

进入 Cloudflare：**Workers & Pages → guoyi-springs-app-cloudflare-v8 → Settings → Variables and Secrets**。

| 名称 | 类型 | 值的要求 |
| --- | --- | --- |
| `AI_TEXT_API_KEY` | Secret / Encrypt | 有文字模型权限的新 Key |
| `AI_IMAGE_API_KEY` | Secret / Encrypt | 有 Seedream 权限的新 Key |
| `R2_PUBLIC_URL` | Text | 保留当前图片桶的公共 HTTPS 根地址 |

选择 Production 配置生产服务。预览分支需要在 Preview 另行配置。密钥只填 Key 本身，不加 `Bearer`、引号或空白。Secret 保存后需要新的对应环境部署；只刷新网页不会让旧部署加载新密钥。

保留现有 R2 绑定和 D1 绑定。文字生成不依赖 R2；图片落库和 Word 导入依赖现有存储。不要随意更换 `CONTENT_SOURCE_ENCRYPTION_KEY`，它用于解密已经保存的 Word 原件。

## 后台一次填齐文字和图片配置

打开 **AI 内容运营中心 → AI服务与每周排期配置**。点击 **一键填入火山文本与图片预设**，会填入下面的配置。

| 配置项 | 填写内容 |
| --- | --- |
| 文本API地址 | `https://ark.cn-beijing.volces.com/api/v3` |
| 文本模型 | `doubao-seed-2-2-turbo-261215`，或已开通的文字接入点 ID |
| 图片API地址 | `https://ark.cn-beijing.volces.com/api/v3` |
| 图片模型 | `doubao-seedream-5-5-261028`，或已开通的图片接入点 ID |
| 图片API适配模式 | 火山引擎 Seedream |
| 图片尺寸 | `2K` |
| 图片输出格式 | JPEG |
| 图片背景 | `opaque`，适合普通文章封面 |
| 图片水印 | 开启 |

如果只切换文字服务，点击 **火山引擎文本预设**。如果只切换图片，使用原来的 **火山引擎Seedream预设**。这两种单独预设保留另一类服务、排期和企业事实。

预设只填表单，不自动保存或调用收费 API。检查模型权限后点击 **保存非密钥配置**。保存后后台重新读取服务端配置，展示仍缺哪些项目。只有显示“配置项已齐全”后，才进入草稿测试；真实权限、余额和效果以生成结果为准。

地址建议只填写上述根地址，后台会追加最终路径。本轮也兼容管理员从官方 cURL 粘贴的精确北京地址末尾 `/chat/completions`、`/images/generations` 或 `/responses`，归一为根地址后调用。带账号密码、查询参数或片段的地址仍会拒绝；相似域名不按官方地址处理。

已有后台 D1 配置优先于 `AI_TEXT_MODEL`、`AI_IMAGE_MODEL`、`AI_TEXT_BASE_URL`、`AI_IMAGE_BASE_URL`。只设置 Cloudflare 的模型变量，不会覆盖后台已经保存的非空旧配置。

## 用一篇草稿验收文字生成

先保存中文内容，并选择固定分类。点击 **AI整理文章**，确认文字 API 调用。成功后检查中文标题、摘要、正文和英文三个字段。材料牌号、数字、链接和企业能力都需要人工核对。

单独点击 **一键翻译英文** 时，只翻译已保存的中文，保留中文、SEO 和图片。提交审核如果发现英文缺项，会按原流程补齐英文；该步骤也可能调用收费文字 API。英文已经由人工填写完整时，不再为补齐调用模型。

整理和翻译成功会使旧审核失效，并取消旧排期。文章不会自动发布。企业事实仍只采用管理员确认的信息，不把导入文件中的宣传承诺自动视为已证实事实。

## 用同一篇草稿验收图片生成

在文章详情填写或本地生成 **图片生成Prompt**，先保存，再点击 **生成图片**。弹窗会确认一次新生成的收费操作。不要用图层拆分提示词测试文章封面。

正常流程是：Seedream 返回图片 → 后端立即下载 → 检查真实 PNG/JPEG 格式和 5MB 限制 → 保存到当前 R2 → 加入文章图片库 → 设为封面。最终封面使用本站 R2 地址，不使用 24 小时有效的火山临时链接。

透明素材在配置页选择 PNG 和 `transparent`，然后保存。透明背景不能使用 JPEG。ChatGPT 网页或 App 生图后上传的通道仍保留，不需要图片 API Key。

生成图片后文章回到草稿，版本增加，原审核和排期失效。检查图片和中英文，再提交人工审核；审核通过后才可排期或发布。`.com` 与 `.cn` 继续读取同一篇新闻和同一份封面。

## 缺项和错误如何处理

文章页增加 **刷新AI配置**，顶部刷新也会重读配置。刚在配置页保存后，可以直接刷新，不必把旧页面中的“未配置”当作最新状态。

| 提示 | 应检查的内容 |
| --- | --- |
| 缺 `AI_TEXT_API_KEY` 或 `AI_IMAGE_API_KEY` | 正确 Pages 项目、Production/Preview 环境，以及设置 Secret 后的新部署 |
| 缺文本/图片模型或API地址 | 后台四个字段是否填写，并点击保存；预填未保存不会生效 |
| 文本模型误填 Seedream | 换成文字模型或对应文字接入点 |
| 图片模型误填豆包文字模型 | 换成 Seedream 或对应图片接入点 |
| 鉴权失败 | Key 是否撤销、失效、填错或加了 `Bearer`；不要发 Key 值排障 |
| 模型未开通、无权限或接入点不存在 | 火山控制台项目、开通状态、模型 ID/接入点 ID 和 Key 权限 |
| 欠费、额度不足或限流 | 火山余额、配额和用量记录 |
| 参数不支持或安全拒绝 | 提示词、模型能力、PNG/JPEG、背景和输出参数 |
| 文字输出截断、拒绝输出或JSON无效 | 保留原稿和任务记录，检查输入长度与提示词，再人工决定是否重试 |
| 图片下载失败或超过5MB | 生成可能已经计费，先查看服务商记录；可手工下载压缩后上传 |
| 请求超时、网络中断或长期处理中 | 先刷新图片库与任务记录，不反复生成；必要时确认取消旧任务恢复人工编辑 |

服务端识别 HTTP 非成功状态和 HTTP 200 内的业务错误。失败记录保留安全的错误线索，隐藏密钥和签名链接。不自动切换收费服务商，也不自动重试图片生成。错误截图只需保留模型、地址、状态和错误码；所有密钥 Value 都要遮住。

## 本轮验收与上线边界

代码级验收使用合成密钥、测试数据库、模拟 R2 和完全拦截的服务响应。路由级测试覆盖配置保存、Word 原件保留、文字整理、图片入库、人工审核与双域读取。提交前同时运行 TypeScript、Vite、Pages Functions 和发布 Worker dry-run。

2026 年 12 月 30 日最终 `pnpm check` 通过：516 项自动测试通过，22 项浏览器用例默认跳过。浏览器另外显式运行，Chromium 覆盖 22 项、WebKit 覆盖 19 项，分套通过；文字与图片两套共 11 项用例也分别在最终代码上重新通过。TypeScript、Vite、Pages Functions 编译和发布 Worker dry-run 全部通过。

独立审查发现的转义签名链接脱敏问题已修复，并增加 16 项合成回归。错误及成功任务的证据快照隐藏 Key、URL 凭据和签名查询参数；实际文章字段里的正常链接保留。未审核发布、失败不覆盖原稿、版本锁和图片幂等继续由服务端校验。

本轮开发不直接修改生产 Secrets、D1 或 R2，不执行线上 SQL，也不替管理员开通模型、充值或点击收费生成。真实 AI 调用需要管理员在新部署加载新密钥后，用一篇草稿完成上述验收。

## 管理员合并与上线顺序

1. 打开本轮 PR，检查文件差异和测试结果，确认后合并到 `main`。不必再次合并 PR #7 或 PR #8，也不必执行 SQL。
2. 在 Cloudflare Pages 确认新的 `main` 生产构建成功。分支预览构建成功与生产部署成功分别核对。
3. 检查 Production 中两个加密 Secret，以及当前 D1、R2 和 `R2_PUBLIC_URL`。如果刚修改 Secret，再创建一次对应环境的新部署。
4. 打开后台，点击 **一键填入火山文本与图片预设**，再点击 **保存非密钥配置**。核对具体缺项；只填 Key 或只预填表单都不算完成配置。
5. 打开一篇草稿，点击 **刷新AI配置**。分别确认文字和图片生成，按本文流程检查结果。任何失败先核对任务和账单，不连续重复点击生成。
6. 人工核实内容、翻译和封面后，提交审核并确认当前版本，再发布或排期。

如果 Preview 复用了 Production 的 D1 或 R2，它就不是隔离的数据测试环境。使用预览网站做内容操作前，管理员须核对绑定；本轮自动验收全部使用本地测试数据，没有向预览或生产 API 写入内容。

## 官方资料

- [用户提供的完整快速开始](https://docs.volcengine.com/docs/ark/quick-start?lang=zh)
- [Chat API](https://docs.volcengine.com/docs/ark/chat-api)
- [文字 JSON 结构化输出](https://docs.volcengine.com/docs/ark/structured-output-beta)
- [深度思考参数](https://docs.volcengine.com/docs/ark/deep-thinking)
- [图片生成 API](https://docs.volcengine.com/docs/ark/image-generation-api)
- [Seedream 5.5](https://docs.volcengine.com/docs/ark/seedream-5-5)
- [火山错误码](https://docs.volcengine.com/docs/ark/error-codes)
- [Cloudflare Pages Secrets](https://developers.cloudflare.com/pages/functions/bindings/#secrets)
- [Cloudflare 环境配置在新部署生效](https://developers.cloudflare.com/pages/configuration/build-configuration/#environment-variables)
