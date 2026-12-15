# Asset Tracker 资产快照

个人月度资产追踪工具。保留现有三币种快照、历史、图表、手动录入、删除、AI 解析与手动解读。数据仍存储在现有 Notion 数据库。

## 私有架构

GitHub Pages 仅保留跳转入口；同一个 Cloudflare Worker 提供 HTML 和 API，Cloudflare Access 在外层认证，Worker 在处理任何业务请求前再次检查受 Access 认证的执行上下文、JWT 的 RS256 签名、固定签发方、应用 Audience、有效期及唯一邮箱。没有旧密码或公开读取的后门。禁用预览地址。任何自定义域名也必须经过相同认证；未配置的来源返回拒绝。写操作要求同源 Origin 和自定义请求头（CSRF 防护）。

## 先止血（生产配置手动操作）

1. Cloudflare Dashboard → Workers & Pages → notion-asset-proxy → Domains / Settings → Domains & Routes：对现有 workers.dev 启用 Access。暂时无法完成时，禁用全部公网路由。关闭 Preview URLs（包括旧版本入口），检查其他域名和路由；不要删除 Worker 或 Notion 数据。
2. Zero Trust → Access controls → Applications：配置专属于该应用的 Allow 规则，Include Emails 仅填自己的精确邮箱。移除其他 Allow、Bypass、Service Auth 等策略，开启邮箱验证码或自己的身份提供商，建议应用会话 8 小时。不要把邮箱、密码、令牌放进 GitHub。
3. 检查历史 Cache Rules、Worker Cache/Cache API 使用及 CDN 缓存，对真实存在的相关缓存执行作用域匹配的清理；确认没有公开缓存命中。workers.dev 没有自行管理的 zone 时，不能声称已完成 zone purge；如无法清理或确认历史缓存，保持旧入口关闭并联系 Cloudflare 支持。此前被别人下载的内容无法追回。

## 部署（仅经所有者明确批准后执行）

- 在独立测试 Worker（不同名字、不同 Access 应用、独立测试数据库和绑定，不接真实 Notion/OpenRouter）先验收。
- 在 Cloudflare Worker Settings → Variables and Secrets 配置 TEAM_DOMAIN（完整 https://...cloudflareaccess.com）、POLICY_AUD（此应用的 Audience）、OWNER_EMAIL（唯一邮箱，建议 Secret）。保留现有 NOTION_TOKEN、DB_ID、OPENROUTER_API_KEY。APP_ORIGIN 默认为生产 workers.dev 地址；测试 Worker 必须设置其精确 HTTPS origin。不要在聊天或仓库中粘贴这些值。
- Wrangler 配置明确 workers_dev=true，preview_urls=false，keep_vars=true；部署前确认 Dashboard Access 应用保护全部路径、预览关闭、没有额外公网路由。任何缺失的认证配置会拒绝全部业务请求。
- 本地运行 `node --test tests/security.test.mjs`。Node 22.15+，无需第三方 npm 包。若有 Wrangler，使用 `npx wrangler deploy --dry-run --outdir .wrangler-dry-run` 验证打包（不要提交输出）。
- 只有用户另行批准后才可运行 `wrangler deploy`，然后验证生产 Worker Access 策略仍有效、旧/预览入口关闭或受保护，再合并并启用 Pages 跳转。不可回滚到匿名读取版本；失败时保持访问关闭。
- 旧 APP_KEY/ASSET_AUTH_PASSWORD 在本版本中不再使用，成功验收后可由所有者从 Cloudflare 删除旧认证密钥。登录/退出由 Access 管理，邮箱验证码或 IdP 密码由所有者自己设置，不需要交给开发者。退出会调用 Access logout，清空当前页面；已签发 token 的平台撤销存在短暂传播时间。

## 验收清单

使用未登录窗口、未授权账号、过期会话、本人账号，分别测试页面、所有 API、旧部署及预览地址。拒绝请求应在访问 Notion / OpenRouter 前失败。测试正向新增、修改、删除仅用专门测试数据库及虚构快照。检查响应 Cache-Control / CDN-Cache-Control 不缓存，确认旧 CDN 缓存已清理；检查退出、失效、返回历史页和多标签页。不要将真实快照、请求正文或 token 放进日志、测试或 PR。

AI 解读仍须手动点击；授权用户主动点击后，金额仍会被发送给原有 OpenRouter 服务。本地测试 mock 上游，不发真实请求。

Chart.js 保留 4.4.1 固定版本并增加 Subresource Integrity 校验；仍依赖原有 CDN/Google Fonts，部署验收时检查图表加载。
