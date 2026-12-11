/*
 * 插件详情页 + 插件列表卡片的「绑定」入口。
 *
 * 为什么这么做：DSH 的 ctx.authorization 只向 Host 暴露 registerFlow，没有对浏览器的
 * Remote 方法，所以插件拿不到宿主的凭据状态。这个文件配合同目录的 bridge.js：
 * 宿主进程在 127.0.0.1:33418 上开了三个接口，页面直接问它。
 *
 *   GET  /status     → 决定显示哪一组按钮（未绑定 / 已绑定）
 *   POST /authorize  → 拿一次授权链接，点「去绑定」时直接在浏览器打开
 *   POST /unbind     → 解绑
 *
 * 两个落点：
 *   - plugins.detail.badge：详情页标题行右侧
 *   - 「已安装插件」列表卡片：平台没开放插槽，用 DOM 注入挂到右侧开关旁边
 *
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

    /**
     * 绑定状态 + 三个动作。详情页和列表卡片共用，避免两处各写一套逻辑。
     *
     * @returns {{state: string, busy: boolean, message: string, bind: Function, unbind: Function, refresh: Function, ask: Function}}
     */
    function useConnector(ctx) {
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

      function ask() {
        askInSession(ctx, '用微盛 SCRM 查一下我的客户列表')
      }

      return { state, busy, message, bind, unbind, refresh, ask }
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

    /* 卡片里的按钮更小，并抬到卡片整卡点击层之上，否则点不动 */
    const MINI = {
      position: 'relative',
      zIndex: 1,
      height: '24px',
      padding: '0 10px',
      borderRadius: '6px',
      border: '1px solid var(--dsw-alias-border-secondary, rgba(0,0,0,.12))',
      background: 'transparent',
      color: 'inherit',
      fontSize: '12px',
      cursor: 'pointer',
    }

    function primaryStyle(base) {
      return {
        ...base,
        background: 'var(--dsw-alias-bg-inverse, #1a1a1a)',
        color: 'var(--dsw-alias-text-inverse, #fff)',
        borderColor: 'transparent',
      }
    }

    function BoundMark(props) {
      const small = props && props.small === true
      return h('span', {
        style: {
          position: 'relative',
          zIndex: 1,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          height: small ? '24px' : '30px',
          padding: small ? '0 2px' : '0 10px',
          borderRadius: '8px',
          fontSize: small ? '12px' : '13px',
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

    /* 详情页标题行右侧：完整版按钮 */
    function DetailButtons(props) {
      const ctx = (props && props.ctx) || DetailButtons.__ctx
      const c = useConnector(ctx)

      let actions
      if (c.state === 'loading') {
        actions = [h('span', { key: 'loading', style: { fontSize: '13px', opacity: 0.6 } }, '读取绑定状态…')]
      } else if (c.state === 'bound') {
        actions = [
          h('span', { key: 'mark' }, h(BoundMark)),
          h('button', { key: 'try', type: 'button', style: BTN, onClick: c.ask }, '去试试'),
          h('button', {
            key: 'unbind',
            type: 'button',
            style: BTN,
            disabled: c.busy,
            onClick: c.unbind,
          }, '解绑'),
        ]
      } else {
        actions = [
          h('button', {
            key: 'bind',
            type: 'button',
            style: primaryStyle(BTN),
            disabled: c.busy,
            onClick: c.bind,
          }, c.busy ? '正在打开…' : '去绑定'),
        ]
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, [
        h('div', {
          key: 'row',
          style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
        }, actions),
        c.message === '' ? null : h('div', {
          key: 'msg',
          style: { fontSize: '12px', lineHeight: 1.6, opacity: 0.6 },
        }, c.message),
        c.state === 'error'
          ? h('button', {
            key: 'retry',
            type: 'button',
            style: { ...BTN, height: '26px', fontSize: '12px', padding: '0 10px', width: 'fit-content' },
            onClick: function () { void c.refresh() },
          }, '重新读取状态')
          : null,
      ])
    }

    /* 插件列表卡片：紧凑版，一行放下 */
    function CardButtons(props) {
      /* 详情页的配置区（view === 'page'）不需要再来一份 */
      if (props && props.view === 'page') return null
      /* 详情页标题下面那个描述位也不需要：上面已经有 plugins.detail.badge 的按钮了 */
      const host = react.useRef(null)
      const [inDetail, setInDetail] = react.useState(false)
      react.useEffect(function () {
        const node = host.current
        if (node !== null && node.closest('[data-plugin-item-detail]') !== null) setInDetail(true)
      }, [])
      const ctx = (props && props.ctx) || CardButtons.__ctx
      const c = useConnector(ctx)
      if (inDetail) return h('span', { ref: host })

      /* 有的列表卡片本身不渲染标题（只有图标），那时自己补一行名字，
         否则用户只看到按钮不知道是哪个插件 */
      const ref = react.useRef(null)
      const [needTitle, setNeedTitle] = react.useState(false)
      react.useEffect(function () {
        const node = ref.current
        if (node === null) return
        const card = node.closest('li')
        const titleRow = card === null ? null : card.querySelector('[class*="titleRow"]')
        setNeedTitle(titleRow === null || titleRow.textContent.trim() === '')
      }, [])

      let body
      if (c.state === 'loading') {
        body = h('span', { key: 'b', style: { fontSize: '12px', opacity: 0.55 } }, '读取绑定状态…')
      } else if (c.state === 'error') {
        body = h('button', {
          key: 'b',
          type: 'button',
          style: MINI,
          onClick: function () { void c.refresh() },
        }, '重新读取状态')
      } else if (c.state === 'bound') {
        body = h('span', {
          key: 'b',
          style: { display: 'inline-flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
        }, [
          h(BoundMark, { key: 'mark', small: true }),
          h('button', { key: 'try', type: 'button', style: MINI, onClick: c.ask }, '去试试'),
          h('button', {
            key: 'unbind',
            type: 'button',
            style: MINI,
            disabled: c.busy,
            onClick: c.unbind,
          }, '解绑'),
        ])
      } else {
        body = h('span', {
          key: 'b',
          style: { display: 'inline-flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
        }, [
          h('button', {
            key: 'bind',
            type: 'button',
            style: primaryStyle(MINI),
            disabled: c.busy,
            onClick: c.bind,
          }, c.busy ? '正在打开…' : '去绑定'),
        ])
      }

      return h('div', {
        ref: function (node) {
          host.current = node
          ref.current = node
        },
        style: { display: 'flex', flexDirection: 'column', gap: '4px' },
      }, [
        needTitle
          ? h('div', {
            key: 'name',
            style: { position: 'relative', zIndex: 1, fontSize: '13px', fontWeight: 500 },
          }, '微盛企微管家 SCRM')
          : null,
        h('div', { key: 'body' }, body),
      ])
    }

    /**
     * 把紧凑版按钮挂进「已安装插件」列表卡片（开关左侧）。
     * 用 MutationObserver 跟踪列表变化：切换标签、滚动懒加载都能补上。
     */
    function mountInstalledEntry(ctx) {
      const ReactDOM = require('react-dom')
      const roots = new Map()

      function sync() {
        const cards = document.querySelectorAll('li[data-plugin-package="dsh-weisheng-scrm"]')
        for (const card of cards) {
          /* 详情页也有同 package 的节点，跳过没有开关的那张 */
          const end = card.querySelector('[class*="cardEnd"]')
          if (end === null || end.querySelector('[data-ws-scrm-entry]') !== null) continue
          const holder = document.createElement('span')
          holder.setAttribute('data-ws-scrm-entry', '')
          holder.style.cssText = 'position:relative;z-index:1;display:inline-flex;align-items:center;gap:8px;margin-right:8px;'
          end.insertBefore(holder, end.firstChild)
          try {
            const root = ReactDOM.createRoot(holder)
            root.render(h(CardButtons, { ctx: ctx }))
            roots.set(holder, root)
          } catch (error) {
            window.console.warn('[weisheng-scrm] 列表卡片入口挂载失败：', error)
          }
        }
        for (const [holder, root] of roots) {
          if (holder.isConnected) continue
          try { root.unmount() } catch {}
          roots.delete(holder)
        }
      }

      const observer = new MutationObserver(function () { sync() })
      observer.observe(document.body, { childList: true, subtree: true })
      sync()

      return function () {
        observer.disconnect()
        for (const [holder, root] of roots) {
          try { root.unmount() } catch {}
          holder.remove()
        }
        roots.clear()
      }
    }

    function apply(ctx) {
      DetailButtons.__ctx = ctx
      CardButtons.__ctx = ctx

      try {
        ctx.slots.inject('plugins.detail.badge', function () {
          try {
            return ctx.slots.register(
              { name: 'plugins.detail.badge', id: 'weisheng-scrm', order: 100 },
              DetailButtons,
            )
          } catch (error) {
            window.console.warn('[weisheng-scrm] 详情按钮注册失败：', error)
            return function () {}
          }
        })
      } catch (error) {
        window.console.warn('[weisheng-scrm] plugins.detail.badge 不可用：', error)
      }

      /* 「已安装插件」那一组卡片没有对外开放插槽（只有可配置插件区有），
         所以这里用 DOM 注入：卡片出现后，把按钮挂到卡片右侧开关旁边。
         平台结构变了最坏的结果是按钮不显示，详情页的入口仍然在。 */
      const stop = mountInstalledEntry(ctx)
      ctx.effect(() => stop)
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})