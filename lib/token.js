/**
 * OAuth 凭据的生命周期管理：写入、判定过期、用 refresh_token 续期。
 *
 * 为什么单独成文件：
 *   index.js 负责「怎么拿到 token」，这里负责「token 过期了怎么办」。
 *   微盛的 access token 只有 3599 秒，如果只写不续，用户装完一小时就会
 *   撞上 401，看起来像插件坏了。续期是必须的一步，不是优化项。
 *
 * 记录里的时间字段：
 *   issued_at  —— 拿到 token 的时刻（毫秒时间戳）
 *   expires_at —— 预计过期时刻（毫秒时间戳），由 issued_at + expires_in 算出
 *   老记录没有这两个字段，remainingMs 返回 null，按「未知」处理并触发一次刷新，
 *   刷新失败就先用旧 token 继续，不阻断连接。
 */

/** authorization flow 的记录地址：<scope>/<id> */
export const RECORD_SCOPE = 'weisheng-scrm'
export const RECORD_ID = 'mcp-oauth'
export const RECORD_KEY = `${RECORD_SCOPE}/${RECORD_ID}`

/** OAuth 授权后 token 落到的凭据引用名（POSIX 标识符，供 MCP headers 引用） */
export const TOKEN_REF = 'WEISHENG_SCRM_MCP_TOKEN'

/** 提前多久算「该续了」：别等到最后一秒，避免请求正好卡在过期瞬间 */
export const EXPIRY_SKEW_MS = 60_000

/**
 * 读取凭据记录。记录不存在或读失败都返回 null，不抛。
 *
 * @param {any} ctx
 * @returns {Promise<any | null>}
 */
export async function readGrant(ctx) {
  try {
    return (await ctx.credentials.readRecord(RECORD_KEY)) ?? null
  } catch {
    return null
  }
}

/**
 * 距离过期还有多少毫秒。老记录（没有 expires_at）返回 null 表示未知。
 *
 * @param {any} payload
 * @returns {number | null}
 */
export function remainingMs(payload) {
  const expiresAt = payload?.expires_at
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null
  return expiresAt - Date.now()
}

/**
 * 是否需要续期。时间未知时也返回 true：用一次刷新换取准确的过期时间。
 *
 * @param {any} payload
 * @returns {boolean}
 */
export function needsRefresh(payload) {
  const left = remainingMs(payload)
  if (left === null) return true
  return left <= EXPIRY_SKEW_MS
}

/**
 * 把一次成功换取/刷新的 token 写回凭据。
 *
 * 两处都要写：
 *   记录 —— 完整 grant（含 refresh_token 和 client 注册信息），供后续续期
 *   引用 —— access token，MCP 行的 Authorization 头只能引用它
 *
 * 刷新响应可能不带新的 refresh_token（未轮换），这时沿用旧值，否则下次续期无据可用。
 *
 * @param {any} ctx
 * @param {any} tokens
 * @param {any} [clientInfo]
 * @returns {Promise<any>} 实际写入的 payload
 */
export async function saveGrant(ctx, tokens, clientInfo) {
  const issuedAt = Date.now()
  const expiresIn = Number(tokens?.expires_in) || 0
  let written = null

  await ctx.credentials.modifyRecord(RECORD_KEY, async (previous) => {
    const previousPayload = previous?.payload
    const payload = {
      ...tokens,
      client: clientInfo ?? previousPayload?.client,
      refresh_token: tokens?.refresh_token ?? previousPayload?.refresh_token,
      issued_at: issuedAt,
      ...(expiresIn > 0 ? { expires_at: issuedAt + expiresIn * 1000 } : {}),
    }
    written = payload
    return { kind: 'grant', payload }
  })

  if (tokens?.access_token) {
    await ctx.credentials.set(TOKEN_REF, tokens.access_token)
  }

  return written ?? { ...tokens, issued_at: issuedAt }
}

/**
 * 用记录里的 refresh_token 换一个新的 access token。
 *
 * @param {any} ctx
 * @param {string} endpoint MCP 端点，用来重新发现授权服务并作为 RFC 8707 的 resource
 * @returns {Promise<{ ok: boolean, payload?: any, reason?: string }>}
 */
export async function refreshGrant(ctx, endpoint) {
  const record = await readGrant(ctx)
  const payload = record?.payload
  const refreshToken = payload?.refresh_token
  const clientInfo = payload?.client

  if (typeof refreshToken !== 'string' || !refreshToken) return { ok: false, reason: 'no-refresh-token' }
  if (!clientInfo) return { ok: false, reason: 'no-client' }

  const sdk = await import('@modelcontextprotocol/client')
  const serverUrl = new URL(endpoint)
  const info = await sdk.discoverOAuthServerInfo(serverUrl)

  const tokens = await sdk.refreshAuthorization(info.authorizationServerUrl, {
    metadata: info.authorizationServerMetadata,
    clientInformation: clientInfo,
    refreshToken,
    resource: serverUrl,
  })

  const written = await saveGrant(ctx, tokens, clientInfo)
  return { ok: true, payload: written }
}

/**
 * 启动时与定时调用：把记录里的 token 补进凭据引用，过期就续。
 *
 * 三种结局：
 *   有授权且未过期 —— 只把 token 补进引用（DSH 重启后引用仍可能在，但保险）
 *   过期 / 时间未知  —— 刷新；刷新成功后再让 MCP 重连
 *   刷新失败         —— 只要旧 token 还没确定过期就先顶着用，不阻断连接；
 *                        真过期了则返回失败，由用户在工具里重新登录
 *
 * @param {any} ctx
 * @param {{ endpoint: string, restart?: () => Promise<void> | void }} options
 * @returns {Promise<{ status: 'no-grant' | 'fresh' | 'refreshed' | 'stale' | 'expired', payload?: any }>}
 */
export async function maintainGrant(ctx, { endpoint, restart }) {
  const record = await readGrant(ctx)
  const payload = record?.payload
  if (typeof payload?.access_token !== 'string' || !payload.access_token) return { status: 'no-grant' }

  if (!needsRefresh(payload)) {
    await ctx.credentials.set(TOKEN_REF, payload.access_token)
    return { status: 'fresh', payload }
  }

  try {
    const result = await refreshGrant(ctx, endpoint)
    if (!result.ok) {
      const left = remainingMs(payload)
      if (left === null || left > 0) {
        await ctx.credentials.set(TOKEN_REF, payload.access_token)
        return { status: 'stale', payload }
      }
      return { status: 'expired', payload }
    }
    await restart?.()
    return { status: 'refreshed', payload: result.payload }
  } catch (error) {
    ctx.logger?.warn?.(`[weisheng-scrm] token 续期失败：${error?.message ?? error}`)
    const left = remainingMs(payload)
    if (left === null || left > 0) {
      await ctx.credentials.set(TOKEN_REF, payload.access_token)
      return { status: 'stale', payload }
    }
    return { status: 'expired', payload }
  }
}