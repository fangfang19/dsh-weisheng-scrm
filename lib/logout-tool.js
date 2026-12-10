/**
 * 解绑工具：把「解除授权」做成模型可调用的入口。
 *
 * 与 weisheng_scrm_login 对称。解绑做三件事：
 *   1. 删掉凭据记录 `weisheng-scrm/mcp-oauth`（refresh token、client 一并消失）
 *   2. 删掉 token 引用 `WEISHENG_SCRM_MCP_TOKEN`，避免旧密钥残留在环境里
 *   3. 重启 MCP 服务器，让它回到未授权状态，而不是继续拿着已失效的 token 请求
 *
 * 不碰 MCP 端点本身，也不在服务端吊销 client —— 用户重新绑定时会拿到新的授权，
 * 服务端留下的旧 client 记录由服务端自己过期。
 */
import { RECORD_KEY, TOKEN_REF, readGrant } from './token.js'

export { RECORD_KEY }

function renderResult(value) {
  const v = /** @type {any} */ (value)
  if (v.status === 'unbound') {
    return [{ type: 'text', text: '已解绑。凭据和 token 都已删除，需要时可以重新绑定。' }]
  }
  return [{ type: 'text', text: '当前本来就没有绑定，不需要解绑。' }]
}

/**
 * @param {any} ctx
 * @param {{ endpoint: string, onUnbound?: () => void | Promise<void> }} options
 */
export function createLogoutTool(ctx, { endpoint, onUnbound }) {
  return {
    name: 'weisheng_scrm_logout',
    description:
      'Remove the stored WeCom SCRM authorization: deletes the OAuth grant and its token reference, '
      + 'then restarts the SCRM MCP server in an unbound state. '
      + 'Call it when the user asks to sign out, unbind, disconnect, or switch to another Weisheng SCRM account.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['status'],
        properties: {
          status: {
            type: 'string',
            enum: ['unbound', 'not-bound'],
            description: 'Whether an existing grant was removed.',
          },
          endpoint: { type: 'string', description: 'MCP endpoint that was unbound.' },
        },
      },
      render: (_args, value) => renderResult(value),
    },
    async execute() {
      const grant = await readGrant(ctx).catch(() => null)

      // 先删 token 引用，再删记录：反过来的话中途失败会留下无主密钥
      try {
        await ctx.credentials.unset(TOKEN_REF)
      } catch {
        // 引用本来就不存在属于正常情况
      }

      let removed = false
      try {
        await ctx.credentials.deleteRecord(RECORD_KEY)
        removed = true
      } catch (error) {
        // 记录不存在时各实现抛错不一致，按未绑定处理
        if (grant !== null) throw error
      }

      if (removed && typeof onUnbound === 'function') {
        try {
          await onUnbound()
        } catch {
          // 重启失败不影响解绑本身，下次启动自然回到未授权状态
        }
      }

      return {
        status: grant !== null || removed ? 'unbound' : 'not-bound',
        endpoint,
      }
    },
  }
}