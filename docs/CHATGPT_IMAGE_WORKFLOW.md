# ChatGPT 与火山引擎配图运营说明

后台保留两种配图通道：在 ChatGPT 网页或 App 生图后手工上传，或由后台调用图片 API。按本轮要求，API 通道新增火山引擎 Seedream 5.5 预设。两种通道都使用现有 R2 和文章图片库，继续人工审核与定时发布。

## 代码交付与上线

火山引擎配图功能已通过 PR #7 合并，该 PR 包含 PR #6 的双通道功能，无需重复合并 PR #6。关闭文本深度思考的 PR #8 也已合并。本轮文字与图片配置补全使用独立分支 `feat/ark-text-image-completion`，继续通过 PR 等待管理员检查，不直接修改或部署生产。两个服务一起配置时，请使用[火山文字与图片 API 配置和验收](ARK_TEXT_IMAGE_SETUP.md)。

本次无需新增 SQL，不重建 D1，不修改原新闻、产品或留言。已有的 `0002` 迁移不要重复执行。`.com` 和 `.cn` 仍共用现有新闻 API 和数据库。

## 先准备火山引擎密钥与模型权限

1. 在火山方舟的 [API Key 管理](https://ark.volcengine.com/region:cn-beijing/apiKey) 中创建新密钥。聊天中已经贴出的密钥建议撤销，不要继续用于生产。
2. 在火山方舟的 [模型开通管理](https://ark.volcengine.com/region:cn-beijing/openManagement) 中确认 Seedream 5.5 服务已开通，并检查账户额度。
3. 本轮预设使用您指定的 `doubao-seedream-5-5-261028`。如果账户只允许通过推理接入点调用，请填写该账户有权限的 `ep-...` 接入点 ID。

ChatGPT 会员与火山引擎 API 是不同服务。后台 API 按火山账户规则计费，密钥不会从 ChatGPT 登录状态中获取。

## 在 Cloudflare 配置图片密钥

进入 Cloudflare 控制台：

**Workers & Pages → guoyi-springs-app-cloudflare-v8 → Settings → Variables and Secrets**

1. 选择 **Production（生产环境）**。
2. 添加或编辑名称为 `AI_IMAGE_API_KEY` 的变量。
3. 值填写新建的火山方舟 API Key。仅粘贴密钥本身，不加 `Bearer`、引号或前后空格。
4. 选择 **Secret / Encrypt（加密）** 并保存。名称仍叫 `AI_IMAGE_API_KEY`，不用改成 `ARK_API_KEY`。
5. 保留原来的 `AI_TEXT_API_KEY`、R2 绑定和 `R2_PUBLIC_URL`。切换图片服务不修改文本整理或翻译服务。
6. 合并本轮 PR，等待 Cloudflare **main 分支生产部署成功**，再刷新后台。修改密钥后需要新的部署才能生效。

测试分支预览网站时，应在 **Preview（预览环境）** 单独配置密钥并完成新的预览部署。预览和生产环境分别配置。

不要把密钥写入 GitHub、前端代码、`VITE_*` 变量、服务地址或网站后台表单。密钥放在 Pages 项目，不放到独立的定时发布 Worker。

## 在网站后台切换为火山引擎

进入 **AI 内容运营中心 → AI 服务与每周排期配置**，点击 **火山引擎Seedream预设**。该按钮仅预填图片配置，不调用付费接口，也不自动保存。

| 配置项 | 预设或建议值 |
| --- | --- |
| 图片 API 适配模式 | 火山引擎 Seedream |
| 图片 API 根地址 | `https://ark.cn-beijing.volces.com/api/v3` |
| 图片模型 | `doubao-seedream-5-5-261028`，或账户有权限的接入点 ID |
| 图片尺寸 | `2K`；可按需要选择 `1K` 或 `1.5K` |
| 图片输出格式 | JPEG；需要透明背景时选择 PNG |
| 图片背景 | 文章封面建议 `opaque`；透明素材选择 `transparent` |
| 图片水印 | 默认开启，生成图片带“AI 生成”水印 |

检查后点击 **保存非密钥配置**。已有后台配置优先于 Cloudflare 的 `AI_IMAGE_BASE_URL` 与 `AI_IMAGE_MODEL`，因此只改 Cloudflare 地址或模型变量不足以切换服务；请在后台选择预设并保存。

地址建议填写根地址，服务端会自动追加 `/images/generations`。本轮兼容从官方 cURL 粘贴的精确北京完整接口地址，并先归一到官方根地址。火山图片模式使用固定官方根地址，避免把图片密钥发送到错误服务。

火山模式不发送 OpenAI 的 `quality`、`output_compression` 或 `n` 参数。透明背景只能输出 PNG，界面会帮助调整格式，服务端也会校验。手工上传仍接受 PNG、JPEG 和 WebP；火山 API 输出只使用 PNG 或 JPEG。

## 火山文本整理与英文翻译：关闭深度思考

文本与图片服务独立配置。使用火山整理文章和翻译英文时，在 Cloudflare Pages 的相应环境配置加密密钥 `AI_TEXT_API_KEY`，并在后台保存文本 API 根地址 `https://ark.cn-beijing.volces.com/api/v3`。文本模型可以填写已开通的 `doubao-seed-2-2-turbo-261215`，或对应的 `ep-...` 文本推理接入点 ID；不要填写 Seedream 图片模型。

`functions/_shared/ai-content-ai.ts` 中的 `generateText`（文章整理）与 `generateTranslation`（英文翻译）复用以下后端请求结构。`messages` 沿用各函数已有的系统约束与文章数据，`key` 来自服务端 `AI_TEXT_API_KEY`，不写入请求正文：

```typescript
const response = await apiJSON(base, "/chat/completions", key, {
  model,
  ...textRequestOptions(base),
  response_format: { type: "json_object" },
  messages,
});
```

对于上述官方火山根地址，`textRequestOptions(base)` 返回：

```json
{ "thinking": { "type": "disabled" } }
```

因此文章整理、单独英文翻译，以及整理后补齐英文的请求都关闭深度思考。火山该文本模型默认开启深度思考；关闭可减少不必要的思考开销，但不保证长文处理一定在现有超时内完成。其他 OpenAI 或兼容服务返回空选项，不发送火山专用参数；图片请求不受影响。无需新增数据库字段、后台开关或环境变量，既有配置缺失、请求失败和人工审核规则保持不变。

该参数适配已通过 PR #8 合并。新增组合预设、缺项提示和配置刷新详见[新版完整配置指南](ARK_TEXT_IMAGE_SETUP.md)，由管理员检查本轮 PR 后合并并等待新的 Cloudflare 生产部署成功。

## 方式一：ChatGPT 生图后手工上传

这条流程不需要 `AI_IMAGE_API_KEY`。后台不会登录或自动操作 ChatGPT 账户。

1. 打开 **AI 内容运营中心 → 文章详情**，检查标题、摘要和图片建议。
2. 点击 **生成配图提示词**，按文章主题调整构图、主体和风格。这一步在浏览器本地完成，不调用收费 AI。
3. 保存文章与 Prompt，再复制提示词。复制失败时，在可见文本框中手工全选复制。
4. 在 ChatGPT 网页或 App 粘贴并生图。检查弹簧结构是否合理，不添加虚假的企业设备、客户标志或认证。
5. 下载 PNG、JPEG 或 WebP，单张不超过 5MB。
6. 回到后台，选择来源和文件，点击 **上传并加入图片库**。这一步不替换封面，不修改版本、审核或排期。
7. 在图库点击 **选择为封面**。原审核失效，旧排期取消。
8. 核对中英文内容与图片，重新提交人工审核，再排期或发布。

同一篇文章可以保存多张候选图片。选择历史图片不重复创建来源记录。上传后关联失败时，页面保留本次上传地址；先核对图库，再重试关联，不要反复上传同一文件。

## 方式二：后台调用火山图片 API

先保存文章和 Prompt，再点击 **生成图片** 或 **重新生成图片**，确认一次新生成的收费操作。

本轮按文章 Prompt 进行单张文生图。服务端使用以下调用结构，并追加企业真实性与弹簧结构安全约束：

```json
{
  "model": "doubao-seedream-5-5-261028",
  "prompt": "横向弹簧技术文章概念配图，结构合理，不展示虚构厂房、客户标志或认证",
  "size": "2K",
  "response_format": "url",
  "output_format": "jpeg",
  "background": "opaque",
  "stream": false,
  "watermark": true
}
```

本轮不传参考图片，不开启 `layer_decomposition` 或组图。您提供的图层拆分示例需要待拆分图片，并可能产生大量图层，不用于普通文章封面生成。

火山返回的图片链接有效期为 24 小时。后台会立即下载，验证真实图片格式与 5MB 大小限制，再转存现有 R2。最终封面使用自己的 R2 地址，不依赖火山临时链接。

成功生成后，图片进入图库并自动设为封面。文章回到草稿，版本更新，原审核失效且排期取消，需要重新审核。

生成不会自动重试，不会自动切换到另一家收费服务。重复点击与重复请求受到持久任务键保护。超时或下载失败时，服务商可能已生成并计费；先核查任务和火山用量，再决定是否明确发起新的生成。

## 失败提示与处理

| 后台提示 | 处理方法 |
| --- | --- |
| 未配置图片服务 | 检查 Production 的 `AI_IMAGE_API_KEY`、新生产部署和后台图片配置 |
| 火山鉴权失败 | 检查新火山密钥是否有效，是否误保留了 OpenAI Key |
| 模型未开通或无权限 | 在火山方舟开通 Seedream，核对模型 ID；必要时改用有权限的 `ep-...` |
| 账户欠费或额度不足 | 在火山费用中心或方舟控制台检查余额、额度与模型开通状态 |
| 限流或排队额度不足 | 核查 IPM 限制和服务记录，等待后人工决定是否新生成 |
| 安全检查未通过 | 修改 Prompt 并人工确认，不自动重复调用 |
| 图片参数无效 | 检查火山模式、尺寸及 PNG/JPEG；透明背景必须 PNG |
| 超时或计费结果未知 | 先核查任务与火山用量，不反复点击生成 |
| 下载失败或图片超过 5MB | 服务商可能已计费；先核查结果，可手工下载压缩后上传，或调整参数后明确新生成 |
| 素材版本冲突 | 刷新查看最新内容，旧任务不能覆盖新版封面 |
| 长期处于 AI 处理中 | 确认取消旧任务并恢复人工编辑，之后重新审核 |

服务端也检查 HTTP 200 响应内的业务错误，不会将错误响应当成成功图片。任务与诊断记录会隐藏密钥和临时链接签名。

## 原 OpenAI 与兼容服务

保留 OpenAI Images 预设与兼容模式，方便以后由管理员手动选择。OpenAI 模式仍要求自己的密钥和图片模型；切换预设不会自动改写文本服务或排期，也不会发起网络请求。

兼容模式保持旧 `model`、`prompt`、`n` 请求结构，不发送火山专用参数。火山 Seedream 5.5 请使用专用模式，不要用旧兼容模式代替。

## 审核与发布规则

图片库入库、生成图片和选择封面都不会直接发布。更换封面使原人工审核失效，并取消旧排期。已发布文章须先撤回，再换图和重新审核。

重新发布继续使用原新闻 ID。`.com` 和 `.cn` 共用这篇新闻；英文版继续读取已审核的英文标题、摘要和正文。

本轮不启用自动选题，不直接部署定时发布 Worker，不修改现有调度开关。已部署且启用的发布 Worker 按重新审核后的排期处理。

## 官方资料

- [火山文本 Chat API](https://docs.volcengine.com/docs/ark/chat-api)
- [火山结构化 JSON 输出](https://docs.volcengine.com/docs/ark/structured-output-beta)
- [火山深度思考开关](https://docs.volcengine.com/docs/ark/deep-thinking)
- [火山引擎图片生成 API](https://docs.volcengine.com/docs/ark/image-generation-api)
- [Seedream 5.5 教程与模型 ID](https://docs.volcengine.com/docs/ark/seedream-5-5)
- [火山方舟错误码](https://docs.volcengine.com/docs/ark/error-codes)
- [Cloudflare Pages 加密密钥](https://developers.cloudflare.com/pages/functions/bindings/#secrets)
- [Cloudflare 配置在下一次部署生效](https://developers.cloudflare.com/pages/configuration/build-configuration/#environment-variables)

开发验收使用本地数据库、模拟 R2 和模拟服务响应。没有使用聊天中的火山密钥，也没有调用生产接口或产生真实生图费用。上线后的实际服务权限与生成效果，需要管理员使用新密钥验证。
