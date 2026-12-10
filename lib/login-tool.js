/**
 * 授权工具：让「登录 / 重新授权」这件事有一个用户说得出、模型调得到的入口。
 *
 * 为什么要有它：
 *   DSH 的 `ctx.authorization` 只有 Host 侧的 registerFlow / begin / cancel，
 *   它**没有**通过 API Gateway 暴露给浏览器（客户端 bundle 里一处调用都没有），
 *   所以「插件详情页出现一个登录按钮」这件事，靠插件自己注册 flow 是做不出来的。
 *   官方自己的 DeepSeek 账号是另外加了一个 `account/startSignIn` Remote 方法
 *   才让设置页出现按钮；第三方插件普遍也是自建 UI 或提供命令。
 *
 *   本插件选择最轻的一条：把授权做成一个模型可调用的工具。用户在对话里说
 *   「登录微盛」/「重新授权 SCRM」，模型调用它，插件的 flow 就跑起来。
 *   不需要额外发布客户端 bundle，也不需要宿主开新的 Remote 命名空间。
 *
 * 为什么 interaction 只实现必要的两件事：
 *   工具调用没有可以弹窗的界面，所以 `notify` 收进挂起列表、`prompt` 直接
 *   以「已拒绝」收场——本插件的 flow 用浏览器回调拿 code，本来就从不提问。
 */
import { spawn } from 'node:child_process'
import { RECORD_KEY, needsRefresh, refreshGrant, remainingMs } from './token.js'

export { RECORD_KEY }

/**
 * 交给操作系统的默认浏览器打开一个 URL。
 *
 * 不引第三方依赖：三平台各一条命令足够，失败只是「没自动弹出来」，
 * 工具结果里仍然带着链接，用户复制粘贴即可。
 *
 * @param {string} url
 * @returns {Promise<boolean>} 是否成功交给系统
 */
function openInBrowser(url) {
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]]
      : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]]

  return new Promise((resolve) => {
    let settled = false
    const done = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true })
      child.on('error', () => done(false))
      child.on('spawn', () => {
        child.unref()
        done(true)
      })
    } catch {
      done(false)
    }
  })
}

/**
 * 判断这条记录里是否已经有一份可用的授权。
 *
 * 只看有没有 token 字段，不做真实网络校验：工具的目的不是验证有效性
 * （MCP 连接自己会暴露 token 过期），而是告诉用户「已经授权过，要不要重来」。
 *
 * @param {any} ctx
 * @returns {Promise<{ authorized: boolean, hasRefresh: boolean }>}
 */
async function readGrantState(ctx) {
  try {
    const record = await ctx.credentials.readRecord(RECORD_KEY)
    const payload = record?.payload
    const accessToken = payload?.access_token
    return {
      authorized: typeof accessToken === 'string' && accessToken.length > 0,
      hasRefresh: typeof payload?.refresh_token === 'string',
      needsRefresh: payload ? needsRefresh(payload) : false,
      remainingMs: payload ? remainingMs(payload) : null,
    }
  } catch {
    return { authorized: false, hasRefresh: false, needsRefresh: false, remainingMs: null }
  }
}

/**
 * 把剩余有效期说成人话：工具返回里直接给用户看。
 *
 * @param {number | null} ms
 * @returns {string}
 */
function describeRemaining(ms) {
  if (ms === null) return '有效期未知（旧记录没有时间戳）'
  if (ms <= 0) return '已过期'
  const minutes = Math.round(ms / 60000)
  return minutes >= 60 ? `剩余约 ${(minutes / 60).toFixed(1)} 小时` : `剩余约 ${minutes} 分钟`
}

/**
 * 构造工具定义。
 *
 * 用原始 ToolDefinition 而不是 `defineTool`：插件以纯 ESM 发布，不依赖
 * @deepseek-ai/dsh-tools 的类型化辅助函数，少一个 peer 依赖。
 *
 * @param {any} ctx
 * @param {{ endpoint: string, onAuthorized?: () => void }} options
 */
export function createLoginTool(ctx, { endpoint, onAuthorized }) {
  return {
    name: 'weisheng_scrm_login',
    description:
      'Authorize this WeCom SCRM account, or re-authorize after the current grant expired. '
      + 'Opens the Weisheng sign-in page in the browser and finishes on its own once the user approves. '
      + 'Call it when the user asks to sign in, log in, connect, or reconnect Weisheng SCRM, '
      + 'or when SCRM tool calls report a missing or expired credential.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        force: {
          type: 'boolean',
          description:
            'Start a fresh authorization even when a stored grant already exists. '
            + 'Default false: an existing grant is reported instead of overwritten.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['status'],
        properties: {
          status: {
            type: 'string',
            enum: ['authorized', 'refreshed', 'already-authorized', 'cancelled'],
            description: 'How the attempt ended.',
          },
          browserOpened: {
            type: 'boolean',
            description: 'Whether the sign-in page was handed to the default browser.',
          },
          authorizeUrl: {
            type: 'string',
            description: 'Sign-in page, present when the browser could not be opened automatically.',
          },
          messages: {
            type: 'array',
            items: { type: 'string' },
            description: 'Progress notices the flow reported during the attempt.',
          },
          endpoint: { type: 'string', description: 'MCP endpoint being authorized.' },
        },
      },
      render: (_args, value) => {
        const v = /** @type {any} */ (value)
        if (v.status === 'already-authorized') {
          const detail = v.messages?.[0] ? `（${v.messages[0]}）` : ''
          return [{ type: 'text', text: `已经授权过了${detail}（${v.endpoint}）。若要重新授权，请在参数里加 force: true。` }]
        }
        if (v.status === 'refreshed') {
          return [{ type: 'text', text: `原有授权仍在，已用 refresh token 静默续期（${v.messages?.[0] ?? '已更新'}），不需要重新登录。` }]
        }
        if (v.status === 'cancelled') {
          return [{ type: 'text', text: '授权没有完成，用户取消了这次登录。需要时再调用一次即可重试。' }]
        }
        const tail = v.browserOpened
          ? '登录页已在浏览器中打开，用户完成登录后授权会自动写入。'
          : `浏览器没有自动打开，请把下面这个链接交给用户：${v.authorizeUrl ?? '（未取得链接）'}`
        return [{ type: 'text', text: `授权完成，SCRM 连接已就绪。${tail}` }]
      },
    },
    async execute(args, exec) {
      const force = /** @type {any} */ (args)?.force === true

      if (!force) {
        const state = await readGrantState(ctx)

        // 还有效：直接告诉用户，不用打扰
        if (state.authorized && !state.needsRefresh) {
          return {
            status: 'already-authorized',
            browserOpened: false,
            messages: [describeRemaining(state.remainingMs)],
            endpoint,
          }
        }

        // 快过期/已过期但手里有 refresh token：先静默续期，成功就不必让用户再登一次
        if (state.authorized && state.needsRefresh && state.hasRefresh) {
          try {
            const refreshed = await refreshGrant(ctx, endpoint)
            if (refreshed.ok) {
              onAuthorized?.()
              return {
                status: 'refreshed',
                browserOpened: false,
                messages: [describeRemaining(remainingMs(refreshed.payload))],
                endpoint,
              }
            }
          } catch {
            // 续期失败就退回完整授权流程，别把用户卡在这里
          }
        }
      }

      /** 挂起的进度通知，工具返回时一并带出 */
      const messages = []
      /** 交给系统打开浏览器的那个 Promise；返回前 await，否则 browserOpened 会是旧值 */
      let opening
      /** flow 报出的登录页地址 */
      let authorizeUrl

      const outcome = await ctx.authorization.begin({
        key: RECORD_KEY,
        method: 'oauth',
        signal: exec.signal,
        interaction: {
          notify: (notice) => {
            if (notice?.message) messages.push(String(notice.message))
            if (notice?.url && opening === undefined) {
              authorizeUrl = String(notice.url)
              // 只在第一次拿到地址时交给系统，避免重复开标签页
              opening = openInBrowser(authorizeUrl)
            }
          },
          // 本 flow 用浏览器回调拿 code，从不提问；真被问到说明实现变了，
          // 按「用户拒绝」收场好过把工具挂在这里等一个没人能看见的问题。
          prompt: async () => {
            const error = new Error('authorization prompt declined: this flow is browser-callback based')
            error.name = 'AuthorizationDeclinedError'
            throw error
          },
        },
      })

      const browserOpened = opening === undefined ? false : await opening

      if (outcome?.status === 'authorized') {
        onAuthorized?.()
        return { status: 'authorized', browserOpened, ...(authorizeUrl === undefined || browserOpened ? {} : { authorizeUrl }), messages, endpoint }
      }

      return {
        status: 'cancelled',
        browserOpened,
        ...(authorizeUrl === undefined ? {} : { authorizeUrl }),
        messages,
        endpoint,
      }
    },
  }
}
