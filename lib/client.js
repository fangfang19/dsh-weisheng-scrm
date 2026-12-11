/*
 * 插件详情页的「绑定」区块。
 *
 * 为什么这么做：DSH 的 ctx.authorization 只向 Host 暴露 registerFlow，没有对浏览器的
 * Remote 方法，所以插件拿不到宿主的凭据状态。这个文件配合同目录的 bridge.js：
 * 宿主进程在 127.0.0.1:33418 上开了三个接口，页面直接问它。
 *
 *   GET  /status     → 决定显示哪一组按钮（未绑定 / 已绑定）
 *   POST /authorize  → 拿一次授权链接，点「去绑定」时直接在浏览器打开
 *   POST /unbind     → 解绑
 *
 * 落点是 plugins.detail.badge：详情页标题行右侧，按钮就在插件名旁边。
 * 插件被关掉时这份前端代码根本不会加载，所以按钮天然「开启后才出现」。
 */
window.__ModuleLoader__.load({
  id: 'dsh-weisheng-scrm',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    const react = require('react')
    const h = react.createElement
    const inject = ['slots']

    /** 本地桥地址：端口与 bridge.js 的 PORT 保持一致，它是 OAuth 回调地址的一部分 */
    const BRIDGE = 'http://127.0.0.1:33418'

    async function callBridge(path, method) {
      const response = await fetch(BRIDGE + path, {
        method: method || 'GET',
        headers: { 'content-type': 'application/json' },
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body && body.error ? body.error : 'HTTP ' + response.status)
      return body
    }

    /* 去试试仍走会话：那是一句业务提问，需要模型去调 MCP 工具 */
    function askInSession(ctx, prompt) {
      const workspace = ctx.get('uiWorkspace')
      if (workspace === undefined) return false
      try {
        workspace.startSession(undefined, { prompt: prompt, whenDraftExists: 'replace' })
        return true
      } catch (error) {
        window.console.warn('[weisheng-scrm] 拉起会话失败：', error)
        return false
      }
    }

    const BTN = {
      height: '30px',
      padding: '0 14px',
      borderRadius: '8px',
      border: '1px solid var(--dsw-alias-border-secondary, rgba(0,0,0,.12))',
      background: 'transparent',
      color: 'inherit',
      fontSize: '13px',
      cursor: 'pointer',
    }

    function primaryStyle() {
      return {
        ...BTN,
        background: 'var(--dsw-alias-bg-inverse, #1a1a1a)',
        color: 'var(--dsw-alias-text-inverse, #fff)',
        borderColor: 'transparent',
      }
    }

    function BoundMark() {
      return h('span', {
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          height: '30px',
          padding: '0 10px',
          borderRadius: '8px',
          fontSize: '13px',
          color: 'var(--dsw-alias-text-secondary, rgba(0,0,0,.6))',
        },
      }, [
        h('span', {
          key: 'dot',
          style: { width: '6px', height: '6px', borderRadius: '50%', background: '#1aa86b' },
        }),
        h('span', { key: 'text' }, '已绑定'),
      ])
    }

    function ConnectorButtons(props) {
      const ctx = (props && props.ctx) || ConnectorButtons.__ctx
      /** 'loading' | 'unbound' | 'bound' | 'error' */
      const [state, setState] = react.useState('loading')
      const [busy, setBusy] = react.useState(false)
      const [message, setMessage] = react.useState('')
      const timer = react.useRef(null)

      const refresh = react.useCallback(function () {
        return callBridge('/status').then(
          function (value) {
            setState(value && value.bound ? 'bound' : 'unbound')
          },
          function (error) {
            window.console.warn('[weisheng-scrm] 读取绑定状态失败：', error)
            setState('error')
          },
        )
      }, [])

      react.useEffect(function () {
        void refresh()
        return function () {
          if (timer.current !== null) clearInterval(timer.current)
        }
      }, [refresh])

      /* 授权在浏览器里完成后，页面还开着，轮询几次就能自动变成「已绑定」 */
      function watchBinding() {
        if (timer.current !== null) clearInterval(timer.current)
        const startedAt = Date.now()
        timer.current = setInterval(function () {
          void refresh().then(function () {
            if (Date.now() - startedAt > 180000 && timer.current !== null) {
              clearInterval(timer.current)
              timer.current = null
            }
          })
        }, 2000)
      }

      function bind() {
        if (busy) return
        setBusy(true)
        setMessage('')
        callBridge('/authorize', 'POST').then(
          function (value) {
            if (value && value.url) {
              window.open(value.url, '_blank', 'noopener')
              setMessage('已在浏览器打开授权页，完成后这里会自动变成「已绑定」。')
              watchBinding()
            } else {
              setMessage('没有拿到授权链接，请重试。')
            }
          },
          function (error) {
            window.console.warn('[weisheng-scrm] 生成授权链接失败：', error)
            /* 本地桥没起来时退回老路：交给会话里的工具去授权 */
            const opened = askInSession(ctx, '登录微盛 SCRM')
            setMessage(opened ? '本地服务未就绪，已在对话里发起登录。' : '本地服务未就绪，请重启 DSH 后重试。')
          },
        ).then(function () {
          setBusy(false)
        })
      }

      function unbind() {
        if (busy) return
        setBusy(true)
        setMessage('')
        callBridge('/unbind', 'POST').then(
          function () {
            setState('unbound')
            setMessage('已解绑，授权信息已清除。')
          },
          function (error) {
            window.console.warn('[weisheng-scrm] 解绑失败：', error)
            setMessage('解绑失败：' + (error && error.message ? error.message : '未知错误'))
          },
        ).then(function () {
          setBusy(false)
        })
      }

      let actions
      if (state === 'loading') {
        actions = [h('span', { key: 'loading', style: { fontSize: '13px', opacity: 0.6 } }, '读取绑定状态…')]
      } else if (state === 'bound') {
        actions = [
          h('span', { key: 'mark' }, h(BoundMark)),
          h('button', {
            key: 'try',
            type: 'button',
            style: BTN,
            onClick: function () {
              askInSession(ctx, '用微盛 SCRM 查一下我的客户列表')
            },
          }, '去试试'),
          h('button', {
            key: 'unbind',
            type: 'button',
            style: BTN,
            disabled: busy,
            onClick: unbind,
          }, '解绑'),
        ]
      } else {
        actions = [
          h('button', {
            key: 'bind',
            type: 'button',
            style: primaryStyle(),
            disabled: busy,
            onClick: bind,
          }, busy ? '正在打开…' : '去绑定'),
        ]
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, [
        h('div', {
          key: 'row',
          style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
        }, actions),
        message === ''
          ? null
          : h('div', {
            key: 'msg',
            style: { fontSize: '12px', lineHeight: 1.6, opacity: 0.6 },
          }, message),
        state === 'error'
          ? h('button', {
            key: 'retry',
            type: 'button',
            style: { ...BTN, height: '26px', fontSize: '12px', padding: '0 10px', width: 'fit-content' },
            onClick: function () { void refresh() },
          }, '重新读取状态')
          : null,
      ])
    }

    /* 详情页标题行右侧的徽标位：按钮就在插件名旁边，不用滚到页面底部 */
    function TitleActions(props) {
      const ctx = (props && props.ctx) || TitleActions.__ctx
      return h(ConnectorButtons, { ctx: ctx })
    }

    function apply(ctx) {
      TitleActions.__ctx = ctx
      ConnectorButtons.__ctx = ctx
      try {
        ctx.slots.inject('plugins.detail.badge', function () {
          try {
            return ctx.slots.register(
              { name: 'plugins.detail.badge', id: 'weisheng-scrm', order: 100 },
              TitleActions,
            )
          } catch (error) {
            window.console.warn('[weisheng-scrm] 区块注册失败：', error)
            return function () {}
          }
        })
      } catch (error) {
        window.console.warn('[weisheng-scrm] plugins.detail.badge 不可用：', error)
      }
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})