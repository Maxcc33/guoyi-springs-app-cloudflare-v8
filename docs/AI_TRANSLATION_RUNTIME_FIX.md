# 一键翻译立即失败：Cloudflare 运行时兼容修复

本次修复旧 Cloudflare 兼容日期下 AI 请求在发送前立即失败的问题。用户在 `.com` 后台点击一键翻译后立即报错，历史任务记录为“AI 服务请求失败或超时”。同一句错误已在真实 Cloudflare 本地运行时复现。

本分支 `fix/ai-translation-gateway-response` 基于已合并 PR #11 的 `main`。本轮只通过新 PR 交付，不直接合并或部署生产。

## 失败原因与修改

原代码对文字请求、图片生成请求和临时图片下载使用 `redirect: "error"`。Cloudflare 在兼容日期 `2026-12-22` 起默认支持该模式。更早日期且未启用 `fetch_redirect_error` 标志的运行时会在请求发出前抛出 `TypeError`。原后端把该异常转换为通用“请求失败或超时”。[1] [2]

修复统一使用 `redirect: "manual"`，不调整全局兼容日期。API 返回 301、302、303、307 或 308 时，后端取消未读响应体并返回固定错误。临时图片下载继续拒绝所有非成功响应，并取消未读响应体。

系统不跟随 `Location`，不把 Authorization 转发到目标地址，不回显重定向地址、原始响应或密钥。不增加失败重试、不延长超时、不更换模型。图片生成或下载失败仍提示计费可能已发生，要求管理员先核对服务商记录。

本轮未读取生产 Pages 项目的实际兼容日期。生产 Key、模型权限、余额和到方舟的真实网络调用由管理员合并后验收；本轮自动测试不使用真实 AI。

## 真实运行时回归

`tests/cloudflare-ai-runtime.test.ts` 使用 Wrangler 已安装的 Miniflare/workerd 和 esbuild，打包并调用真实 `generateTranslation` / `generateImage`。兼容日期固定为 `2026-01-01`，所有出站请求路由到内存模拟 Worker，不能访问真实 AI。

覆盖旧 `redirect:error` 的发送前 TypeError 和零出站请求。在同一运行时检查修复后翻译成功、图片生成及下载成功，以及下载没有 Authorization。文字 API、图片 API和临时图片下载分别覆盖五种重定向状态，检查没有目标请求、没有重复生图或错误信息泄露。

`tests/ark-service-completion.test.ts` 继续使用真实管理路由和本地 SQLite。新增重定向失败用例从已审核、已排期文章开始，检查中英文字段与版本不变，旧审核及排期失效，任务失败且只有一次上游请求。

完整测试继续覆盖素材导入、管理认证、并发版本保护、人工审核、发布和原留言等业务。浏览器回归覆盖一键翻译、收费确认、图片入库、新闻编辑删除、七种屏幕宽度和保存按钮。

```bash
pnpm check
RUN_BROWSER_TESTS=1 RUN_ARK_SERVICE_BROWSER_TESTS=1 pnpm exec vitest run \
  tests/ai-image-browser.test.ts tests/ark-service-browser.test.ts \
  tests/admin-responsive-browser.test.ts tests/admin-browser.test.ts \
  tests/news-management-browser.test.ts
BROWSER_ENGINE=webkit RUN_BROWSER_TESTS=1 RUN_ARK_SERVICE_BROWSER_TESTS=1 \
  pnpm exec vitest run tests/ai-image-browser.test.ts \
  tests/ark-service-browser.test.ts tests/admin-responsive-browser.test.ts
```

浏览器命令需要先启动本地 Vite 服务。`pnpm check` 的 Pages 步骤只编译 Functions，Worker 步骤使用 `--dry-run`，均不部署生产。

## 管理员合并后的验收

1. 检查新 PR 的差异与分支构建状态后合并；再确认 `main` 的 Cloudflare 生产部署成功。仅刷新浏览器不能更新后端代码。
2. 进入 `https://guoyisprings.com` 后台。打开一篇草稿，保存中文标题、摘要、正文和 Prompt，再点击一次“一键翻译英文”，确认本次文字调用。
3. 查看历史任务是否成功，并检查三个英文字段。翻译后重新人工审核；不要把草稿直接加入发布队列。
4. 如仍失败，只提供最新任务错误文字。出现鉴权、模型权限或余额错误时按对应提示排查；出现图片计费未知时先查方舟用量，不连续点击生成。

无需新增 SQL、重建 D1/R2、调整域名或录入新的模型地址。保留 `.com/.cn` 共用数据库和现有 API。原新闻、产品、留言、原 Word 和图片不变。后台原五步流程、保存保护与人工审核规则保持不变。

## 参考资料

[1]: https://developers.cloudflare.com/changelog/post/2026-11-28-fetch-redirect-error/ "Cloudflare fetch redirect error 支持变更"
[2]: https://developers.cloudflare.com/workers/configuration/compatibility-flags/ "Cloudflare fetch_redirect_error 兼容标志"
