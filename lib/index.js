/**
 * dsh-weisheng-scrm —— 把微盛企微管家 SCRM 接入 DeepSeek Harness。
 *
 * 接入方式：向 DSH 的 MCP 管理器注册一个 streamable-http MCP 服务器，
 * 指向微盛自有的 MCP 端点。OAuth 授权通过官方 authorization seam 完成。
 *
 * 为什么不走 stdio + 第三方 npm 包：
 *   `mcp-server-weisheng-scrm` 是第三方维护的包（App Key 鉴权、打 open.wshoto.com），
 *   与微盛官方的 `wsmcp.wshoto.com` 不是同一条链路。本插件直接对接官方端点。
 *
 * 为什么需要自定义 OAuth flow：
 *   DSH 的 mcp-client 只接受静态 url + headers，不暴露 MCP SDK 的 authProvider。
 *   官方对这一类「凭据必须由人交出来」的诉求，提供了 authorization flow seam：
 *   插件注册一个 flow，宿主负责与用户对话、拿回调、存记录。
 *   本插件用这个 flow 跑 OAuth，再把拿到的 token 写入 credential ref，
 *   MCP 行的 headers 用 ${credential:...} 引用它。
 *
 * 凭据处理：
 *   插件不打印、不落盘任何 token。token 只写入 DSH 凭据服务。
 */
import { randomBytes } from 'node:crypto'
import { skill } from './skill.js'
import { createLoginTool } from './login-tool.js'
import { RECORD_KEY, TOKEN_REF, maintainGrant, saveGrant } from './token.js'

export const name = 'weisheng-scrm'

/** MCP 管理器与凭据/授权服务就绪后才能注册 */
export const inject = ['mcpManager', 'credentials', 'authorization']

/** 注册到 DSH 的服务器名，工具以 mcp__weisheng-scrm__<tool> 暴露 */
const SERVER_NAME = 'weisheng-scrm'

/** 微盛官方 MCP 端点 */
const DEFAULT_ENDPOINT = 'https://wsmcp.wshoto.com/mcp'

/** 凭据引用名、记录地址与续期逻辑都在 token.js，这里只负责接入 */

/** 回调端口；固定值便于浏览器授权后回到同一地址 */
const CALLBACK_PORT = 33418

/** 回调地址：用 127.0.0.1 而非 localhost，避免先解析到 ::1 连不上 */
const CALLBACK_PATH = '/oauth/callback'
const CALLBACK_URL = `http://127.0.0.1:${CALLBACK_PORT}${CALLBACK_PATH}`

/**
 * @typedef {object} Config
 * @property {string} [endpoint]   MCP 端点，默认官方地址
 * @property {boolean} [enabled]   是否启用，默认 true
 * @property {number} [toolCallTimeoutMs] 工具调用超时，默认 120000
 */

/**
 * 回调页会把 URL 里的参数回显出来，拼进 HTML 前先转义。
 *
 * @param {string} value
 * @returns {string}
 */
function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ))
}

/**
 * 在本地起一个 loopback 回调服务器，等待 OAuth code。
 *
 * @param {AbortSignal} signal
 * @returns {Promise<{ code: string, state?: string, iss?: string }>}
 */
function waitForCallback(signal) {
  return new Promise((resolve, reject) => {
    /** @type {any} */
    let server
    let settled = false
    const finish = (fn, arg) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      try { server?.close() } catch {}
      fn(arg)
    }
    const onAbort = () => finish(reject, new Error('授权已取消'))

    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })

    import('node:http').then(({ createServer }) => {
      if (settled) return
      server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', `http://127.0.0.1:${CALLBACK_PORT}`)
        if (url.pathname !== CALLBACK_PATH) {
          res.writeHead(404).end('Not found')
          return
        }
        const code = url.searchParams.get('code')
        const error = url.searchParams.get('error')
        // 页面只说实际发生的事：带 error 是失败，带 code 才是成功，两者都没有是回调不完整。
        // error 来自 URL，回显前必须转义。
        const heading = error ? '授权未完成' : code ? '已收到授权' : '回调不完整'
        const detail = error
          ? escapeHtml(error)
          : code
            ? '可以关闭此页面，回到 DSH 继续。'
            : '回调里没有 code 参数。'
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(
          `<!doctype html><meta charset="utf-8"><title>${heading}</title>` +
          `<div style="font:16px/1.7 system-ui;padding:56px;text-align:center">` +
          `<h2>${heading}</h2><p>${detail}</p>` +
          (code ? '' : '<p>请回到 DSH 重试。</p>') +
          `</div>`,
        )
        if (error) return finish(reject, new Error(`授权失败：${error}`))
        if (!code) return finish(reject, new Error('回调缺少 code 参数'))
        finish(resolve, {
          code,
          state: url.searchParams.get('state') ?? undefined,
          iss: url.searchParams.get('iss') ?? undefined,
        })
      })
      server.on('error', (err) => finish(reject, err))
      server.listen(CALLBACK_PORT, '127.0.0.1')
    }, reject)
  })
}

/**
 * 注册 OAuth 授权 flow：浏览器授权 → 换 token → 写入凭据。
 *
 * @param {any} ctx
 * @param {string} endpoint
 */
async function registerOAuthFlow(ctx, endpoint) {
  // 记录地址是 `<scope>/<id>` 形式的 branded 字符串，构造规则稳定，
  // 所以直接沿用 token.js 里的常量，不 import dsh-credentials。
  const recordKey = RECORD_KEY

  ctx.authorization.registerFlow({
    key: recordKey,
    label: '微盛企微管家 SCRM',
    methods: [{ id: 'oauth', label: '在浏览器中登录' }],
    async run(session) {
      const sdk = await import('@modelcontextprotocol/client')
      const serverUrl = new URL(endpoint)

      // 每次授权尝试一个新的 state：它既是微盛端点的必填参数（缺了直接
      // 400 invalid_request），也是回调侧防 CSRF 的凭据。放在 run() 里
      // 而不是注册时，因为同一个 flow 会被反复运行（重授权、换账号）。
      const oauthState = randomBytes(16).toString('base64url')

      session.notify({ message: '正在发现授权服务…' })
      const info = await sdk.discoverOAuthServerInfo(serverUrl)

      // 复用已注册的 client，避免每次授权都新增一条注册记录
      let clientInfo
      try {
        const existing = await ctx.credentials.readRecord(recordKey)
        clientInfo = existing?.payload?.client
      } catch {}
      if (!clientInfo) {
        clientInfo = await sdk.registerClient(info.authorizationServerUrl, {
          metadata: info.authorizationServerMetadata,
          scope: 'scrm:tools',
          clientMetadata: {
            client_name: 'DeepSeek Harness (微盛 SCRM)',
            redirect_uris: [CALLBACK_URL],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
            scope: 'scrm:tools',
          },
        })
      }

      const { authorizationUrl, codeVerifier } = await sdk.startAuthorization(
        info.authorizationServerUrl,
        {
          metadata: info.authorizationServerMetadata,
          clientInformation: clientInfo,
          redirectUrl: CALLBACK_URL,
          scope: 'scrm:tools',
          resource: serverUrl,
          // state 是必需的：微盛的授权端点只有在 state + scope 同时存在时才进入
          // RFC 8707 的 target 校验，缺 state 会直接 400 invalid_request。
          // SDK 不自动生成，必须由调用方给出，并在回调里比对回来防 CSRF。
          state: oauthState,
        },
      )

      session.notify({
        message: '请打开下面的页面完成登录，授权后会自动回到 DSH。',
        url: authorizationUrl.toString(),
      })

      const { code, iss, state } = await waitForCallback(session.signal)

      // 回传的 state 必须与本次尝试一致，否则可能是别人构造的回调
      if (state !== oauthState) {
        throw new Error('授权回调的 state 不匹配，已拒绝这次授权')
      }

      session.notify({ message: '已收到授权，正在换取凭证…' })
      const tokens = await sdk.exchangeAuthorization(info.authorizationServerUrl, {
        metadata: info.authorizationServerMetadata,
        clientInformation: clientInfo,
        authorizationCode: code,
        codeVerifier,
        redirectUri: CALLBACK_URL,
        resource: serverUrl,
        ...(iss === undefined ? {} : { iss }),
      })

      // 记录 grant（含 refresh_token 与 client 注册信息）+ 桥接成 credential ref。
      // 记录里同时写入 issued_at / expires_at，后续续期才有依据。
      await saveGrant(ctx, tokens, clientInfo)

      session.notify({ message: '登录完成，SCRM 连接已就绪。' })
    },
  })
}

/**
 * @param {any} ctx
 * @param {Config} [config]
 */
export function apply(ctx, config = {}) {
  const {
    endpoint = DEFAULT_ENDPOINT,
    enabled = true,
    toolCallTimeoutMs = 120_000,
  } = config

  if (!enabled) {
    ctx.logger?.info?.(`[${name}] 已禁用，跳过注册`)
    return
  }

  const url = endpoint || DEFAULT_ENDPOINT

  ctx.mcpManager.register(SERVER_NAME, {
    transport: 'streamable-http',
    url,
    headers: {
      Authorization: `Bearer \${credential:${TOKEN_REF}}`,
    },
    // 缺 token 时 mcp-client 进 waiting-credentials，不会让整个插件启动失败；
    // 模板展开由 mcpManager 统一开启，插件侧无需重复声明。
    toolCallTimeoutMs,
  })

  ctx.logger?.info?.(`[${name}] 已注册 MCP 端点 ${url}，工具前缀 mcp__${SERVER_NAME}__`)

  // access token 只有 3599 秒：启动补一次，之后每 5 分钟检查，快过期就静默续期。
  // 续期成功后 restart MCP，新的 Authorization 头才会被重新展开。
  const maintain = () =>
    maintainGrant(ctx, {
      endpoint: url,
      restart: async () => {
        await ctx.mcpManager.restart(SERVER_NAME)
        ctx.logger?.info?.(`[${name}] token 已续期，MCP 已重连`)
      },
    }).then((result) => {
      if (result.status === 'expired') {
        ctx.logger?.warn?.(`[${name}] 授权已过期且续期失败，需要用户重新登录`)
      }
      return result
    })

  void maintain().catch((error) => {
    ctx.logger?.warn?.(`[${name}] 启动时检查 token 失败：${error?.message ?? error}`)
  })

  ctx.effect(() => {
    const timer = setInterval(() => {
      void maintain().catch((error) => {
        ctx.logger?.warn?.(`[${name}] 定时续期失败：${error?.message ?? error}`)
      })
    }, 5 * 60 * 1000)
    timer.unref?.()
    return () => clearInterval(timer)
  })

  registerOAuthFlow(ctx, url).catch((error) => {
    ctx.logger?.warn?.(`[${name}] OAuth flow 注册失败：${error?.message ?? error}`)
  })

  // 授权入口：DSH 的 ctx.authorization 没有暴露给浏览器，插件详情页不会长出登录按钮，
  // 所以把「登录 / 重新授权」做成模型可调用的工具，用户在对话里说一句就能触发。
  // tools 服务缺失（headless 精简 profile）时静默跳过，不影响 MCP 连接本身。
  ctx.inject(['tools'], (scoped) => {
    try {
      scoped.effect(() => scoped.tools.register(createLoginTool(scoped, { endpoint: url })))
      ctx.logger?.info?.(`[${name}] 已注册授权工具 weisheng_scrm_login`)
    } catch (error) {
      ctx.logger?.warn?.(`[${name}] 授权工具注册失败：${error?.message ?? error}`)
    }
  })

  // 技能是可选的：没有 skill 服务的 profile（如 headless 精简配置）照样能连 MCP
  ctx.inject(['skills'], (ctx) => {
    try {
      ctx.effect(() => ctx.skills.register(skill))
      ctx.logger?.info?.(`[${name}] 已注册技能 ${skill.name}`)
    } catch (error) {
      ctx.logger?.warn?.(`[${name}] 技能注册失败：${error?.message ?? error}`)
    }
  })
}

export default { name, inject, apply }
