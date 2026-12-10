# DSH 宿主改造建议：把 `authProvider` 透传到 MCP transport

> 面向对象：DSH 宿主（`@deepseek-ai/dsh-mcp-client`）维护方
> 背景：`dsh-plugin-weisheng-scrm` 需要在 MCP 端点上完成 OAuth 授权
> 日期：2026-12-10

---

## 一、结论

DSH 现在缺一行代码：`StreamableHttpConfig` 没有 `authProvider` 字段，`createTransport` 也就没传下去。

而它依赖的 `@modelcontextprotocol/client@2.2.0` **已经完整支持**这个字段。补上之后，所有需要 OAuth 的 DSH 插件都不用自己实现授权流程，插件里的 OAuth 代码可以整段删掉。

| 现状 | 补上之后 |
|---|---|
| 插件自己跑 OAuth，把 token 桥接成 `${credential:REF}` | 插件只声明被授权，token 由 transport 管 |
| 每个要授权的插件重写一遍授权流程 | 写一次，所有插件复用 |
| 401 无法自动刷新，只能靠凭据更新事件触发重连 | 401 自动 `onUnauthorized()` 刷新并重试一次 |
| 缺 token 时卡在 `waiting-credentials` 状态 | 走标准 OAuth 挑战，可交互完成 |

---

## 二、现状：缺口在哪

### 2.1 传输层只接受静态 header

`dsh-mcp-client/src/transport.ts`：

```ts
export function createTransport(config: Config): Transport {
  switch (config.transport) {
    // …
    case 'streamable-http':
      return new StreamableHTTPClientTransport(
        new URL(config.url),
        { requestInit: { headers: config.headers } },   // ← 只有静态 header
      )
  }
}
```

`StreamableHTTPClientTransportOptions` 本身是支持 `authProvider` 的（SDK 2.2.0 `dist/index.d.mts:3356`）：

```ts
type StreamableHTTPClientTransportOptions = {
  /**
   * An OAuth client provider to use for authentication.
   * `token()` is called before every request to obtain the bearer token.
   * When the server responds with 401, `onUnauthorized()` is called (if provided)
   * to refresh credentials, then the request is retried once.
   */
  authProvider?: AuthProvider | OAuthClientProvider
  // …
}
```

### 2.2 配置层没有对应字段

`dsh-mcp-client/src/index.ts` 的 `StreamableHttpConfig` 里，凭据相关只有：

```ts
/** Additional headers attached to MCP requests. */
headers: Record<string, string>
/** Resolve `${credential:…}` in transport strings at runtime … */
expandTemplates: boolean
```

没有 `authProvider`，也没有任何 OAuth 相关字段。

### 2.3 由此产生的连锁限制

| 限制 | 位置 | 后果 |
|---|---|---|
| 只能用静态 header 传 token | `transport.ts` | 插件必须自己实现 OAuth 才能拿到 token |
| 缺 token 时进入 `waiting-credentials` | `connection.ts:338` | 连接挂起，等凭据事件，不发起 OAuth 挑战 |
| 刷新只能靠 `credentials/reference-updated` | `connection.ts:277` | 需要外部主动写凭据才重连，服务端 401 无法自愈 |

### 2.4 当前插件为此付出的代价

`dsh-plugin-weisheng-scrm` 里有约 200 行 OAuth 代码（`lib/index.js` 的 flow 主体 + `lib/login-tool.js`），做三件事：

1. 手动发现授权服务（RFC 9728 / RFC 8414）
2. 手动做动态客户端注册（DCR）
3. 手动处理 PKCE、回调、token 交换、`state` 校验

这些 SDK 都已经实现，只是传输层没接上。插件还额外注册了一个 `weisheng_scrm_login` 工具作为授权入口，因为插件详情页没有按钮 —— 这属于替宿主补交互缺口。

---

## 三、改造方案

### 3.1 配置层：加一个可选字段

`src/index.ts`：

```ts
import type { AuthProvider, OAuthClientProvider } from '@modelcontextprotocol/client'

export interface StreamableHttpConfig {
  // …现有字段…
  /**
   * 传给 MCP transport 的授权提供者。
   * 给出时，transport 每次请求前调用 `token()` 取 bearer token，
   * 401 时调用 `onUnauthorized()` 刷新并重试一次。
   * 与静态 `headers.Authorization` 的关系：provider 有 token 时以它为准。
   */
  authProvider?: AuthProvider | OAuthClientProvider
  /** 跳过 RFC 8414 §3.3 的 issuer 回显校验。会削弱安全性，见 SDK 注释。 */
  skipIssuerMetadataValidation?: boolean
}
```

### 3.2 传输层：透传

`src/transport.ts`：

```ts
case 'streamable-http':
  return new StreamableHTTPClientTransport(
    new URL(config.url),
    {
      requestInit: { headers: config.headers },
      // 新增：透传授权提供者
      ...(config.authProvider === undefined ? {} : { authProvider: config.authProvider }),
      ...(config.skipIssuerMetadataValidation === undefined
        ? {}
        : { skipIssuerMetadataValidation: config.skipIssuerMetadataValidation }),
    },
  )
```

### 3.3 反向兼容

`authProvider` 是可选字段，不传时行为与现在完全一致。现有插件（包括本插件当前的实现）不受影响，可以逐步迁移。

---

## 四、改造后的插件形态

### 4.1 插件侧只需声明

改造后，插件不再需要自己跑 OAuth。理想形态是插件只提供 `OAuthClientProvider` 的存储实现，或完全交给宿主。

最小实现（插件侧）：

```js
// lib/index.js —— 从 260 行降到几十行
const provider = {
  get redirectUrl() { return 'http://127.0.0.1:33418/callback' },
  get clientMetadata() {
    return { client_name: 'DSH 微盛 SCRM', redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }
  },
  clientInformation: () => ctx.credentials.readRecord(RECORD_KEY).then(r => r?.payload?.client),
  saveClientInformation: (info) => ctx.credentials.modifyRecord(RECORD_KEY, () => info),
  tokens: () => ctx.credentials.readRecord(RECORD_KEY).then(r => r?.payload?.tokens),
  saveTokens: (tokens) => ctx.credentials.modifyRecord(RECORD_KEY, () => tokens),
  redirectToAuthorization: (url) => openInBrowser(url),
  saveCodeVerifier: (v) => ctx.credentials.modifyRecord(RECORD_KEY, () => ({ codeVerifier: v })),
  codeVerifier: () => ctx.credentials.readRecord(RECORD_KEY).then(r => r?.payload?.codeVerifier),
}

ctx.mcpManager.register({ /* … */ authProvider: provider })
```

SDK 负责：端点发现、DCR、PKCE、`state`、token 交换、401 刷新重试。

> 注意 SDK 的一个行为：`startAuthorization` 的 `state` 参数**不会自动生成**，需要调用方给出。如果宿主自己组装 URL 而不是走 `startAuthorization`，要显式带上 `state`，否则部分授权服务端会直接返回 `400 invalid_request`。

### 4.2 `mcp.json` 回到干净状态

改造后：

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "weisheng-scrm": { "type": "streamable-http", "url": "https://wsmcp.wshoto.com/mcp" }
  }
}
```

不再需要 `headers.Authorization` 的 `${credential:}` 模板，也不再需要把 token 桥接到 credential ref。

---

## 五、对照：WorkBuddy 是怎么做的

WorkBuddy 的插件规范里，这件事由宿主统一处理，插件只声明一行。

`plugin.json`：

```json
"extensions": { "ai.workbuddy": { "auth": { "mode": "server-side" } } }
```

`mcp.json` 只有地址，规范明文规定**不要放密钥**：

```json
{ "mcpServers": { "weisheng-scrm": {
    "type": "streamable-http", "url": "https://wsmcp.wshoto.com/mcp" } } }
```

官方规范（`plugin-creator/references/components.md`）明确写了行为边界：

> 需要 OAuth 等云端托管授权：`server-side`（请求由本机直发）。要在开放平台录入云端授权配置，包内只声明 `auth.type`，**不得出现客户端密钥**。
>
> 未授权时平台会在发起连接前拦截并引导用户连接，服务不会在用户授权前收到请求。

这条路径下，插件零 OAuth 代码。DSH 补上 `authProvider` 之后，可以达到同样的效果。

---

## 六、验证方法

改造后可用微盛 SCRM 端点实测（该端点已支持标准 MCP OAuth 发现）：

```bash
# 1. 受保护资源元数据
curl -s https://wsmcp.wshoto.com/.well-known/oauth-protected-resource/mcp
# → authorization_servers: ["https://wsmcp.wshoto.com"]
#   scopes_supported: ["scrm:tools"]

# 2. 授权服务元数据
curl -s https://wsmcp.wshoto.com/.well-known/oauth-authorization-server
# → authorization_endpoint / token_endpoint / registration_endpoint
#   code_challenge_methods_supported: ["S256"]
#   grant_types_supported: ["authorization_code", "refresh_token"]
```

两个端点都可正常返回，说明宿主按标准走发现流程即可，无需为微盛做特殊适配。

> 实测提醒：该端点对 `resource` 参数校验严格，必须精确等于 `https://wsmcp.wshoto.com/mcp`。裸域名、带尾斜杠、相对路径都会返回 `invalid_target`。另外连续动态注册会触发限流（`429 temporarily_unavailable`），测试时注意复用 client 注册信息。

---

## 七、优先级建议

| 优先级 | 项 | 说明 |
|---|---|---|
| 高 | `authProvider` 透传 | 改动小（约 10 行），收益覆盖所有 OAuth 类插件 |
| 中 | 401 自动刷新 | SDK 已实现，透传后自动生效 |
| 低 | 授权交互入口 | 插件详情页渲染授权按钮，需要额外设计 slot |
