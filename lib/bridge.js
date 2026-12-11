/**
 * 本地桥：一个常驻在 127.0.0.1:33418 的小服务，同时干三件事。
 *
 * 为什么需要它：
 *   DSH 的浏览器端拿不到宿主的凭据状态，插件详情页没法直接问「绑没绑」，
 *   也没法自己拼一个能用的 OAuth 授权链接（要 client 注册信息 + PKCE + state）。
 *   所以把这两件事交给插件自己的宿主进程，用 loopback HTTP 暴露三个接口：
 *
 *   GET  /status     → { bound, expiresAt }          详情页用来决定显示哪一组按钮
 *   POST /authorize  → { url }                       生成一次性授权链接，页面直接打开
 *   POST /unbind     → { bound: false }              解绑：删凭据 + 重启 MCP
 *   GET  /oauth/callback                             浏览器授权后回跳到这里，换 token 并落库
 *
 * 端口固定 33418 是因为它同时是 OAuth 的 redirect_uri，注册时写死了这个地址。
 * 只监听 127.0.0.1，不接受外部连接。
 */
import { randomBytes } from 'node:crypto'
import { readGrant, remainingMs, saveGrant, RECORD_KEY, TOKEN_REF } from './token.js'

const PORT = 33418
const CALLBACK_PATH = '/oauth/callback'
const CALLBACK_URL = `http://127.0.0.1:${PORT}${CALLBACK_PATH}`

/** 一次授权尝试的有效期：超过这个时间没人回来就丢掉，避免占着 pending */
const ATTEMPT_TTL_MS = 5 * 60 * 1000

/** 微信/浏览器都可能带上的预检与跨端口请求，统一放行（只在本机回环地址上） */
function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-private-network': 'true',
    'cache-control': 'no-store',
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { ...corsHeaders(), 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' })
  res.end(html)
}

/** 读 JSON 请求体。员工配置很小，64KB 足够，超了直接拒，不陪着传 */
function readJsonBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * @param {{ ctx: any, endpoint: string, restart?: () => Promise<void> | void, employees?: any }} options
 */
export function createBridge({ ctx, endpoint, restart, employees }) {
  /** 当前挂起的一次授权尝试 */
  let pending = null
  let server = null
  let listening = null

  async function status() {
    const payload = (await readGrant(ctx))?.payload ?? null
    const left = remainingMs(payload)
    const hasToken = typeof payload?.access_token === 'string' && payload.access_token.length > 0
    return {
      bound: hasToken && (left === null || left > 0),
      expiresAt: typeof payload?.expires_at === 'number' ? payload.expires_at : null,
      endpoint,
    }
  }

  /** 复用记录里已注册的 client，避免每次授权都新增一条注册记录 */
  async function clientInformation() {
    try {
      const existing = await ctx.credentials.readRecord(RECORD_KEY)
      return existing?.payload?.client
    } catch {
      return undefined
    }
  }

  /**
   * 生成（或复用）一个授权链接。同时把 state / PKCE / 结果 Promise 挂到 pending 上，
   * 等浏览器带着 code 回到 /oauth/callback 时再兑现。
   */
  async function authorize() {
    const now = Date.now()
    if (pending !== null && now - pending.createdAt < ATTEMPT_TTL_MS && pending.url) {
      return { url: pending.url }
    }

    const sdk = await import('@modelcontextprotocol/client')
    const serverUrl = new URL(endpoint)
    const info = await sdk.discoverOAuthServerInfo(serverUrl)

    let clientInfo = await clientInformation()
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

    const oauthState = randomBytes(16).toString('base64url')
    const { authorizationUrl, codeVerifier } = await sdk.startAuthorization(
      info.authorizationServerUrl,
      {
        metadata: info.authorizationServerMetadata,
        clientInformation: clientInfo,
        redirectUrl: CALLBACK_URL,
        scope: 'scrm:tools',
        resource: serverUrl,
        state: oauthState,
      },
    )

    const attempt = {
      createdAt: now,
      url: authorizationUrl.toString(),
      state: oauthState,
      codeVerifier,
      clientInfo,
      info,
      serverUrl,
      settled: false,
      resolve: null,
      reject: null,
      result: null,
    }
    attempt.result = new Promise((resolve, reject) => {
      attempt.resolve = resolve
      attempt.reject = reject
    })
    // 没人回来时别留下一个永远 pending 的 Promise
    attempt.result.catch(() => {})
    pending = attempt
    setTimeout(() => {
      if (pending === attempt && !attempt.settled) {
        attempt.settled = true
        pending = null
        attempt.reject?.(new Error('授权超时，请重新点击「去绑定」'))
      }
    }, ATTEMPT_TTL_MS).unref?.()

    return { url: attempt.url }
  }

  /** 等这次授权落地（凭据已写入）。signal 中止时 reject。 */
  function waitForResult(signal) {
    const attempt = pending
    if (attempt === null) return Promise.reject(new Error('没有正在进行的授权'))
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new Error('授权已取消'))
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort, { once: true })
      attempt.result.then(
        (value) => { signal?.removeEventListener('abort', onAbort); resolve(value) },
        (error) => { signal?.removeEventListener('abort', onAbort); reject(error) },
      )
    })
  }

  async function completeAuthorization(params) {
    const attempt = pending
    if (attempt === null) throw new Error('没有正在进行的授权')
    if (attempt.settled) throw new Error('这次授权已经处理过了')

    const code = params.get('code')
    const error = params.get('error')
    const state = params.get('state') ?? undefined
    if (error) throw new Error(`授权失败：${error}`)
    if (!code) throw new Error('回调缺少 code 参数')
    if (state !== attempt.state) throw new Error('授权回调的 state 不匹配，已拒绝这次授权')

    const sdk = await import('@modelcontextprotocol/client')
    const tokens = await sdk.exchangeAuthorization(attempt.info.authorizationServerUrl, {
      metadata: attempt.info.authorizationServerMetadata,
      clientInformation: attempt.clientInfo,
      authorizationCode: code,
      codeVerifier: attempt.codeVerifier,
      redirectUri: CALLBACK_URL,
      resource: attempt.serverUrl,
      ...(params.get('iss') === null ? {} : { iss: params.get('iss') ?? undefined }),
    })

    await saveGrant(ctx, tokens, attempt.clientInfo)

    attempt.settled = true
    pending = null
    attempt.resolve?.({ ok: true })

    if (typeof restart === 'function') {
      try {
        await restart()
      } catch (error) {
        ctx.logger?.warn?.(`[weisheng-scrm] 绑定后重启 MCP 失败：${error?.message ?? error}`)
      }
    }
    return true
  }

  async function unbind() {
    const grant = await readGrant(ctx).catch(() => null)
    try {
      await ctx.credentials.unset(TOKEN_REF)
    } catch {
      // 引用不存在属于正常情况
    }
    try {
      await ctx.credentials.deleteRecord(RECORD_KEY)
    } catch (error) {
      if (grant !== null) throw error
    }
    if (typeof restart === 'function') {
      try {
        await restart()
      } catch (error) {
        ctx.logger?.warn?.(`[weisheng-scrm] 解绑后重启 MCP 失败：${error?.message ?? error}`)
      }
    }
    return { bound: false }
  }

  function handler(req, res) {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders())
      res.end()
      return
    }

    if (url.pathname === CALLBACK_PATH) {
      completeAuthorization(url.searchParams).then(
        () => sendHtml(res, 200,
          '<!doctype html><meta charset="utf-8"><title>授权完成</title>'
          + '<div style="font:16px/1.8 system-ui;padding:56px;text-align:center">'
          + '<h2>已绑定</h2><p>可以关闭这个页面，回到 DSH 继续。</p></div>'),
        (error) => sendHtml(res, 400,
          '<!doctype html><meta charset="utf-8"><title>授权未完成</title>'
          + '<div style="font:16px/1.8 system-ui;padding:56px;text-align:center">'
          + `<h2>授权未完成</h2><p>${String(error?.message ?? error)}</p><p>请回到 DSH 重试。</p></div>`),
      )
      return
    }

    if (url.pathname === '/status' && req.method === 'GET') {
      status().then((value) => sendJson(res, 200, value), (error) => sendJson(res, 500, { error: String(error?.message ?? error) }))
      return
    }

    if (url.pathname === '/authorize' && req.method === 'POST') {
      authorize().then(
        (value) => sendJson(res, 200, value),
        (error) => sendJson(res, 500, { error: String(error?.message ?? error) }),
      )
      return
    }

    if (url.pathname === '/unbind' && req.method === 'POST') {
      unbind().then(
        (value) => sendJson(res, 200, value),
        (error) => sendJson(res, 500, { error: String(error?.message ?? error) }),
      )
      return
    }

    /* 面板上的 AI 员工：配置读写都在本地，不经过任何远端 */
    if (url.pathname === '/employees' || url.pathname.startsWith('/employees/')) {
      if (employees === undefined) {
        sendJson(res, 503, { error: '员工存储未就绪' })
        return
      }
      if (url.pathname === '/employees' && req.method === 'GET') {
        employees.list().then(
          (items) => sendJson(res, 200, { items }),
          (error) => sendJson(res, 500, { error: String(error?.message ?? error) }),
        )
        return
      }
      if (url.pathname === '/employees' && req.method === 'POST') {
        readJsonBody(req)
          .then((body) => employees.create(body))
          .then(
            (item) => sendJson(res, 200, { item }),
            (error) => sendJson(res, 400, { error: String(error?.message ?? error) }),
          )
        return
      }
      if (url.pathname === '/employees/update' && req.method === 'POST') {
        readJsonBody(req)
          .then((body) => employees.update(body?.id, body))
          .then(
            (item) => sendJson(res, 200, { item }),
            (error) => sendJson(res, 400, { error: String(error?.message ?? error) }),
          )
        return
      }
      if (url.pathname === '/employees/remove' && req.method === 'POST') {
        readJsonBody(req)
          .then((body) => employees.remove(body?.id))
          .then(
            (value) => sendJson(res, 200, value),
            (error) => sendJson(res, 400, { error: String(error?.message ?? error) }),
          )
        return
      }
    }

    sendJson(res, 404, { error: 'not found' })
  }

  /** 起监听。端口被占（上次没退干净）时抛错，由调用方记录并放弃。 */
  async function start() {
    if (listening) return listening
    const { createServer } = await import('node:http')
    server = createServer(handler)
    listening = new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(PORT, '127.0.0.1', () => {
        server.off('error', reject)
        ctx.logger?.info?.(`[weisheng-scrm] 本地桥已就绪 http://127.0.0.1:${PORT}`)
        resolve(true)
      })
    })
    return listening
  }

  function stop() {
    try {
      server?.close()
    } catch {}
    server = null
    listening = null
    if (pending !== null && !pending.settled) {
      pending.settled = true
      pending.reject?.(new Error('授权已取消'))
      pending = null
    }
  }

  return { start, stop, authorize, waitForResult, status, unbind, port: PORT }
}