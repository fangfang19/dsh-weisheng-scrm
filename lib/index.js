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
import { createLogoutTool } from './logout-tool.js'
import { createBridge } from './bridge.js'
import { createEmployeeStore } from './employees.js'
import { RECORD_KEY, TOKEN_REF, maintainGrant } from './token.js'

export const name = 'weisheng-scrm'

/** MCP 管理器与凭据/授权服务就绪后才能注册 */
export const inject = ['mcpManager', 'credentials', 'authorization']

/** 注册到 DSH 的服务器名，工具以 mcp__weisheng-scrm__<tool> 暴露 */
const SERVER_NAME = 'weisheng-scrm'

/** 微盛官方 MCP 端点 */
const DEFAULT_ENDPOINT = 'https://wsmcp.wshoto.com/mcp'

/** 凭据引用名、记录地址与续期逻辑都在 token.js，这里只负责接入 */

/** 授权桥的端口与回调地址都在 bridge.js，那边同时是 OAuth 的 redirect_uri */

/**
 * @typedef {object} Config
 * @property {string} [endpoint]   MCP 端点，默认官方地址
 * @property {boolean} [enabled]   是否启用，默认 true
 * @property {number} [toolCallTimeoutMs] 工具调用超时，默认 120000
 */

/**
 * 注册 OAuth 授权 flow：浏览器授权 → 换 token → 写入凭据。
 *
 * 授权链接的生成、回调服务器的监听、token 的落库都在 bridge.js；
 * 这里只负责把它挂到 DSH 的 authorization seam 上，让对话里的
 * `weisheng_scrm_login` 也能走同一条链路。
 *
 * @param {any} ctx
 * @param {any} bridge
 */
async function registerOAuthFlow(ctx, bridge) {
  // 记录地址是 `<scope>/<id>` 形式的 branded 字符串，构造规则稳定，
  // 所以直接沿用 token.js 里的常量，不 import dsh-credentials。
  const recordKey = RECORD_KEY

  ctx.authorization.registerFlow({
    key: recordKey,
    label: '微盛企微管家 SCRM',
    methods: [{ id: 'oauth', label: '在浏览器中登录' }],
    async run(session) {
      session.notify({ message: '正在准备授权页面…' })

      // 生成一次性授权链接（含 state 与 PKCE），与详情页按钮走同一个入口
      const { url } = await bridge.authorize()

      session.notify({
        message: '请打开下面的页面完成登录，授权后会自动回到 DSH。',
        url,
      })

      // 回调由 bridge 收下并换 token，这里只等结果，避免两处各起一个服务器抢同一个端口
      await bridge.waitForResult(session.signal)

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

  // 本地桥：常驻 127.0.0.1:33418，既是 OAuth 回调地址，也给插件详情页提供
  // 「绑没绑 / 要授权链接 / 解绑」三个接口。端口被占时只记录，不影响 MCP 本身。
  const bridge = createBridge({
    ctx,
    endpoint: url,
    employees: createEmployeeStore(),
    restart: async () => {
      await ctx.mcpManager.restart(SERVER_NAME)
    },
  })
  void bridge.start().catch((error) => {
    ctx.logger?.warn?.(`[${name}] 本地桥启动失败（端口 33418 可能被占用）：${error?.message ?? error}`)
  })
  ctx.effect(() => () => bridge.stop())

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

  registerOAuthFlow(ctx, bridge).catch((error) => {
    ctx.logger?.warn?.(`[${name}] OAuth flow 注册失败：${error?.message ?? error}`)
  })

  // 授权入口：DSH 的 ctx.authorization 没有暴露给浏览器，插件详情页不会长出登录按钮，
  // 所以把「登录 / 重新授权」做成模型可调用的工具，用户在对话里说一句就能触发。
  // tools 服务缺失（headless 精简 profile）时静默跳过，不影响 MCP 连接本身。
  ctx.inject(['tools'], (scoped) => {
    try {
      scoped.effect(() => scoped.tools.register(createLoginTool(scoped, { endpoint: url })))
      ctx.logger?.info?.(`[${name}] 已注册授权工具 weisheng_scrm_login`)
      scoped.effect(() => scoped.tools.register(createLogoutTool(scoped, {
        endpoint: url,
        onUnbound: () => {
          try {
            ctx.mcpManager.restart(SERVER_NAME)
          } catch (error) {
            ctx.logger?.warn?.(`[${name}] 解绑后重启 MCP 失败：${error?.message ?? error}`)
          }
        },
      })))
      ctx.logger?.info?.(`[${name}] 已注册解绑工具 weisheng_scrm_logout`)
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
