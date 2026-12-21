# 管理员认证迁移与部署预检

本次只替换共享认证、登录及修改密码逻辑。已有 `DB`、`R2`、`ADMIN_JWT_SECRET`、`R2_PUBLIC_URL` 绑定保持不变。不创建新数据库，不重置现有管理员，不执行远程 SQL。新增可选 secret `ADMIN_LEGACY_BOOTSTRAP_HASH`，未配置时不启用历史初始化记录的引导登录。

## 先迁移限流表，再部署代码

登录使用现有 `DB` 中的独立表，以 Cloudflare 提供的客户端 IP 的 SHA256 为桶键。每个 IP 每15分钟最多30次格式有效的登录尝试，成功尝试也计数。超过限制返回429及 `Retry-After`。记录不包含用户名或原始 IP，超过一天的旧桶在登录时清理。

后端协作任务已将下述表和索引加入 `migrations/0002_ai_content_operations.sql`；本认证子任务没有修改 migrations：

```sql
CREATE TABLE IF NOT EXISTS admin_login_attempts (
  bucket_key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_window
  ON admin_login_attempts(window_start);
```

先在本地应用全部迁移，再在得到授权的生产部署步骤中先应用此增量迁移，最后发布代码。表不存在或 D1 不可用时登录返回503，不绕过限流。不要只部署代码而漏建表。共享办公网络会共用30次额度；无 `CF-Connecting-IP` 的本地请求共用 `unknown` 桶。生产流量应由 Cloudflare 接收，不信任自定义 `X-Forwarded-For`。

## 各类旧账号的处理

| 数据库 `password_hash` | 验证方式 | 登录成功后的处理 |
| --- | --- | --- |
| `pbkdf2-sha256$v1$100000$<盐>$<摘要>` | WebCrypto PBKDF2-SHA256，100000迭代，16字节盐及32字节摘要，无填充 base64url | 不重复写入 |
| 64位十六进制 SHA256 | 真实验证 UTF-8 `password + guoyi_salt_2024` | 使用随机盐升级为 PBKDF2 |
| 真实 `$2a$`、`$2b$`、`$2y$` bcrypt | bcryptjs 真实 compare；2y 标记归一化为2b | 使用随机盐升级为 PBKDF2 |
| `0001_cms_tables.sql` 中精确历史初始化值 | 默认拒绝；只有显式配置的真实旧 SHA256 引导摘要才可验证 | 验证后升级为 PBKDF2 |
| 其他未知、损坏或不支持的格式 | 拒绝，不猜测密码 | 由管理员走受控恢复 |

历史初始化值的内容未知，迁移脚本里关于默认密码的旧注释不能证明该哈希对应那个密码。代码没有内置默认密码，也不会因为 bcrypt 前缀而接受某个通用密码。引导开关仅作用于该精确历史记录，不作用于其他 bcrypt 或其他管理员哈希。

新密码继续兼容前端的至少6位约束，上限1024个 JavaScript 字符；登录不提高旧密码的最小长度。用户名保留 trim 行为，上限256个字符。bcrypt 的原算法只使用前72字节：旧 bcrypt 账号超过该长度时仍按 bcrypt 语义验证，升级后 PBKDF2 使用本次输入的完整密码，建议该类用户确认实际输入并立即修改密码。未知初始化记录或已遗失密码的账号无法由哈希推断恢复，部署前必须完成下述预检。

## 显式生成历史引导 secret

只有数据库管理员确认该账号仍保留精确历史初始化值，且已经通过授权渠道确认原密码时，才配置此 secret。这里的原密码必须是管理员实际确认的密码，不能凭迁移注释猜测。不把密码、摘要或 `.dev.vars` 加入 Git，不在聊天、部署日志或终端命令参数中输入密码。

在管理员自己的本地终端运行以下命令。密码从隐藏的终端提示读取，代码中没有任何密码值；终端只输出旧 SHA256 摘要：

```sh
python3 - <<'PY'
import getpass
import hashlib
password = getpass.getpass('已确认的原管理员密码（输入不显示）: ')
print(hashlib.sha256((password + 'guoyi_salt_2024').encode('utf-8')).hexdigest())
PY
```

将得到的64位十六进制摘要作为 Cloudflare Pages 相应环境的 **secret** `ADMIN_LEGACY_BOOTSTRAP_HASH` 保存。预览和生产配置分开设置。该摘要也是凭据材料，不提交到仓库。完成受控登录后，检查该账号已经是 PBKDF2 格式，再立即删除引导 secret。对于无法确认的密码，通过经过授权的账号恢复流程写入新的 PBKDF2 哈希；不要批量改掉所有管理员的现有密码。

## JWT 与接口兼容

登录路径、POST JSON `{username,password}` 与成功响应 `{token,username}` 不变。修改密码仍是 PUT `/api/admin/password`，字段为 `{oldPassword,newPassword}`。类型错误、缺字段、超长、非法 JSON、不存在的账号及密码错误的登录请求统一返回401和 `用户名或密码错误`。基础配置或限流数据库故障返回通用503，不泄漏环境变量、SQL或堆栈。

新 JWT 使用 UTF-8 JSON 与严格 base64url。校验要求签名有效、header 为 HS256/JWT、exp 为尚未到期的整数、id 为正安全整数、username 为非空字符串。HMAC 签名用 WebCrypto verify 验证；缺失或空白 secret 拒绝签发和验证。`requireAdmin` 还会查询 `admins`，必须同时存在相同 id 和 username，因此删除/改名的账号立即失效。

保持原来的四个 .com/.cn CORS 白名单与默认回退域名。响应新增 `Vary: Origin`、`Cache-Control: no-store` 和 `X-Content-Type-Options: nosniff`。旧有效 HS256/JWT token 在相同 secret 下继续有效；不轮换 secret 避免全体退出。旧实现无法正确编码 Unicode，已经错误编码的 Unicode token 需要重新登录。

修改密码和登录迁移均使用原哈希作为条件更新，避免并发请求覆盖刚修改的密码。密码更改不会自动废除所有历史 JWT，因为现有表没有 token 版本字段；JWT 仍维持原7天有效期。如需全体失效，应在另行授权后轮换 JWT secret。

## 部署前检查清单

1. 检查真实 D1 的 `admins` 行和哈希类别，在安全管理终端处理，不将哈希导出到 PR。尤其确认历史初始化记录是否仍存在，是否有用户依赖原来的错误默认密码分支。
2. 确保至少一个真实 SHA256、真实 bcrypt 或已经使用 PBKDF2 的管理员持有已知密码。若只剩未知历史初始化记录，先完成显式引导或受控恢复，不能先发布再处理。
3. 使用非生产本地 D1 或预览环境验证每种实际存在的旧哈希登录成功后升级。确认 `admins` 的 id/username 仍与在用 token 一致，且 `ADMIN_JWT_SECRET` 保持原值。
4. 确认新增登录限流表和索引已先迁移。验证第31次格式有效尝试返回429，窗口过后可再次尝试；确认 D1 绑定、secret 和 R2 原绑定仍存在。
5. 打包中必须包含生产依赖 bcryptjs；vitest 与 `@cloudflare/workers-types` 是开发依赖。Cloudflare 上验证 PBKDF2 100000迭代和真实 bcrypt 的 CPU 预算，尤其是高 cost 的历史 bcrypt。不能靠提高迭代数突破 Workers 的100000上限。
6. 验证允许域名的 OPTIONS/CORS、现有前端登录及改密、新闻等原有后台接口；验证被删除/改名账号的旧 token 不能继续访问。
7. 引导登录成功并确认升级后删除引导 secret。保留受控备份和回滚方案；回滚旧认证代码将重新带回其默认密码漏洞，并且旧代码不能验证新 PBKDF2，因此不能作为安全回滚方式。

## 本地测试状态

测试在 `tests/auth.test.ts`，使用运行时生成的测试专用密码和哈希，不访问生产，不执行远程 SQL。`vitest run tests/auth.test.ts` 的60项测试全部通过。覆盖随机盐PBKDF2（与Node原生独立计算交叉核对）、真实旧SHA256及bcrypt三种前缀、历史引导的显式限制、Unicode JWT、签名篡改、过期和非法字段、缺secret、管理员存在性、请求校验、限流窗口和并发密码更新。

指定认证文件及单测通过严格 TypeScript 检查（Cloudflare Workers + WebWorker 类型）和 `git diff --check`。本地 SQLite 实际执行建表及同一限流 UPSERT，验证1至31次计数、900秒边界重置及不同桶隔离。esbuild 的浏览器目标打包成功；本地 Miniflare/workerd 已运行验证100000次PBKDF2、真实bcrypt及中文JWT。

额外的本地Miniflare D1全接口烟测无响应，已停止，未得到结果；当前D1接口层测试采用有状态替身，限流SQL另外经过实际SQLite验证。生产账号兼容、实际Cloudflare CPU预算和真实环境绑定检查均未执行，部署前仍须完成预检。

## 最终补充验证

`tests/auth-integration.test.ts` 新增3项真实SQLite集成测试全部通过：实际调用登录handler，验证旧SHA256成功登录后升级且原密码仍能登录；验证真实bcrypt升级后持续登录；验证实际D1兼容SQL持久限流与不同IP隔离。测试数据库应用真实0001和0002，本地测试专用账号不写入生产。该补充替代上文仅接口替身覆盖的局限，不改变上线前真实账号/CPU预算/绑定预检要求。
