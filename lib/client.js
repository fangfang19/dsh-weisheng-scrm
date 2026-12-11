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

    async function callBridge(path, method, body) {
      const response = await fetch(BRIDGE + path, {
        method: method || 'GET',
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload && payload.error ? payload.error : 'HTTP ' + response.status)
      return payload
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

    /* ── AI 员工 ──────────────────────────────────────────────────────────
       员工不是运行期注册的 Agent 预设（那要改平台的组合树），而是一份配置：
       插件只注册一个通用预设，点开员工时用配置拼出一段开场委托填进输入框，
       用户回车即开始。配置存在 ~/.dsh/weisheng-scrm/employees.json。 */

    const MODULE_LABELS = {
      customer: '客户',
      group: '客户群',
      tag: '标签',
      livecode: '活码',
      massend: '群发',
      chance: '商机',
      chat: '会话存档',
    }
    const MODULE_ORDER = ['customer', 'group', 'tag', 'livecode', 'massend', 'chance', 'chat']
    const EMOJIS = ['🤖', '🌱', '📈', '🎯', '🧭', '📮', '🧾', '🛎️']

    const SURFACE = 'var(--dsw-alias-bg-secondary, rgba(127,127,127,.07))'
    const BORDER = '1px solid var(--dsw-alias-border-secondary, rgba(127,127,127,.24))'
    const MUTED = 'var(--dsw-alias-text-secondary, rgba(127,127,127,.9))'

    function useEmployees() {
      /* null 表示还在读，避免闪一下空态 */
      const [items, setItems] = react.useState(null)
      const [error, setError] = react.useState('')

      const reload = react.useCallback(function () {
        return callBridge('/employees').then(
          function (value) {
            setItems(Array.isArray(value.items) ? value.items : [])
            setError('')
          },
          function (failure) {
            setItems([])
            setError(failure && failure.message ? failure.message : '读取员工失败')
          },
        )
      }, [])

      react.useEffect(function () {
        void reload()
      }, [reload])

      return { items, error, reload }
    }

    /** 把员工配置拼成一段用户口吻的委托：用户读着像自己在交代，回车就开工 */
    function buildEmployeePrompt(employee) {
      const abilities = (employee.modules || [])
        .filter(function (id) { return MODULE_LABELS[id] !== undefined })
        .map(function (id) { return MODULE_LABELS[id] })
      const lines = ['从现在起，你是我团队里的「' + employee.name + '」。']
      if (employee.role) lines.push('职责：' + employee.role + '。')
      if (employee.instructions) lines.push('工作说明：' + employee.instructions)
      if (abilities.length > 0) lines.push('你能用到的能力：' + abilities.join('、') + '。')
      lines.push('工作方式：需要数据就调用微盛 SCRM 的工具，先确认客户和时间范围；结论用清单给，每条后面跟一句能直接执行的下一步动作，不要泛泛而谈。')
      lines.push('现在先按上面的职责，把今天最该处理的三件事列出来，再等我确认要不要往下做。')
      return lines.join('\n')
    }

    /** 点开员工：把委托填进输入框。startSession 自己会切到对话，别再调 selectPanel，
        那样会把视图从新草稿切回上一个会话，用户看不到刚填好的内容 */
    function openEmployee(ctx, employee) {
      const workspace = ctx.get('uiWorkspace')
      if (workspace === undefined) return false
      try {
        workspace.startSession(undefined, {
          prompt: buildEmployeePrompt(employee),
          whenDraftExists: 'replace',
        })
      } catch (error) {
        window.console.warn('[weisheng-scrm] 拉起员工会话失败：', error)
        return false
      }
      return true
    }

    /* 侧栏图标：跟平台其他一级入口同一列，尺寸由 owner 给 */
    function PanelIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 20
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      }, [
        h('circle', { key: 'a', cx: 9, cy: 8, r: 3.1 }),
        h('path', { key: 'b', d: 'M3.4 19c0-3.1 2.6-5 5.6-5s5.6 1.9 5.6 5' }),
        h('path', { key: 'c', d: 'M15.8 6.3a3 3 0 0 1 0 5.5' }),
        h('path', { key: 'd', d: 'M17.3 14.2c2 .7 3.3 2.3 3.3 4.8' }),
      ])
    }

    function EmployeeCard(props) {
      const employee = props.employee
      const [busy, setBusy] = react.useState(false)
      const abilities = (employee.modules || [])
        .filter(function (id) { return MODULE_LABELS[id] !== undefined })
        .map(function (id) { return MODULE_LABELS[id] })

      function start() {
        const ok = openEmployee(props.ctx, employee)
        if (!ok) props.onNote('没能拉起会话，请确认当前有可用的工作区。')
      }

      function remove() {
        if (!window.confirm('删除员工「' + employee.name + '」？配置会一起删掉。')) return
        setBusy(true)
        callBridge('/employees/remove', 'POST', { id: employee.id }).then(
          function () { props.onChanged() },
          function (failure) {
            props.onNote('删除失败：' + (failure && failure.message ? failure.message : '未知错误'))
          },
        ).then(function () { setBusy(false) })
      }

      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          padding: '16px',
          borderRadius: '12px',
          border: BORDER,
          background: SURFACE,
          minHeight: '150px',
        },
      }, [
        h('div', {
          key: 'head',
          style: { display: 'flex', alignItems: 'center', gap: '10px' },
        }, [
          h('span', {
            key: 'emoji',
            style: {
              width: '34px',
              height: '34px',
              borderRadius: '10px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '18px',
              background: 'var(--dsw-alias-bg-primary, rgba(127,127,127,.12))',
            },
          }, employee.emoji || '🤖'),
          h('div', { key: 'name', style: { fontSize: '14px', fontWeight: 600 } }, employee.name),
        ]),
        h('div', {
          key: 'role',
          style: { fontSize: '13px', lineHeight: 1.6, color: MUTED, flex: 1 },
        }, employee.role || '还没有写职责'),
        abilities.length === 0
          ? null
          : h('div', {
            key: 'tags',
            style: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
          }, abilities.map(function (label, index) {
            return h('span', {
              key: String(index),
              style: {
                fontSize: '11px',
                padding: '2px 8px',
                borderRadius: '999px',
                border: BORDER,
                color: MUTED,
              },
            }, label)
          })),
        h('div', {
          key: 'actions',
          style: { display: 'flex', gap: '8px', alignItems: 'center' },
        }, [
          h('button', {
            key: 'start',
            type: 'button',
            style: Object.assign(primaryStyle(MINI), { height: '28px', padding: '0 12px' }),
            onClick: start,
          }, '开始工作'),
          h('button', {
            key: 'edit',
            type: 'button',
            style: Object.assign({}, MINI, { height: '28px' }),
            onClick: function () { props.onEdit(employee) },
          }, '编辑'),
          h('button', {
            key: 'remove',
            type: 'button',
            style: Object.assign({}, MINI, { height: '28px', color: MUTED }),
            disabled: busy,
            onClick: remove,
          }, '删除'),
        ]),
      ])
    }

    function FieldLabel(props) {
      return h('label', {
        style: { display: 'block', fontSize: '12px', color: MUTED, marginBottom: '6px' },
      }, props.text)
    }

    const INPUT = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '8px 10px',
      borderRadius: '8px',
      border: BORDER,
      background: 'transparent',
      color: 'inherit',
      fontSize: '13px',
      fontFamily: 'inherit',
    }

    /** 新建/编辑员工的表单。一道弹窗搞定，字段就是配置文件的字段 */
    function EmployeeForm(props) {
      const initial = props.initial || {}
      const [name, setName] = react.useState(initial.name || '')
      const [emoji, setEmoji] = react.useState(initial.emoji || '🤖')
      const [role, setRole] = react.useState(initial.role || '')
      const [instructions, setInstructions] = react.useState(initial.instructions || '')
      const [modules, setModules] = react.useState(initial.modules || [])
      const [busy, setBusy] = react.useState(false)
      const [error, setError] = react.useState('')

      function toggle(id) {
        setModules(function (current) {
          return current.indexOf(id) === -1
            ? current.concat([id])
            : current.filter(function (item) { return item !== id })
        })
      }

      function save() {
        if (name.trim() === '') {
          setError('先给员工起个名字')
          return
        }
        setBusy(true)
        setError('')
        const payload = {
          name: name.trim(),
          emoji: emoji,
          role: role.trim(),
          instructions: instructions.trim(),
          modules: modules,
        }
        const path = initial.id ? '/employees/update' : '/employees'
        callBridge(path, 'POST', initial.id ? Object.assign({ id: initial.id }, payload) : payload).then(
          function () { props.onSaved() },
          function (failure) {
            setError(failure && failure.message ? failure.message : '保存失败')
          },
        ).then(function () { setBusy(false) })
      }

      return h('div', {
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 1000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(0,0,0,.32)',
        },
        onClick: function (event) {
          if (event.target === event.currentTarget && !busy) props.onCancel()
        },
      }, h('div', {
        style: {
          width: '520px',
          maxWidth: 'calc(100vw - 48px)',
          maxHeight: 'calc(100vh - 96px)',
          overflow: 'auto',
          padding: '22px',
          borderRadius: '14px',
          background: 'var(--dsw-alias-bg-primary, #fff)',
          color: 'inherit',
          boxShadow: '0 18px 48px rgba(0,0,0,.24)',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        },
      }, [
        h('div', {
          key: 'title',
          style: { fontSize: '16px', fontWeight: 600 },
        }, initial.id ? '编辑员工' : '新建 AI 员工'),

        h('div', { key: 'emoji' }, [
          h(FieldLabel, { key: 'l', text: '头像' }),
          h('div', { key: 'row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            EMOJIS.map(function (item) {
              const active = item === emoji
              return h('button', {
                key: item,
                type: 'button',
                onClick: function () { setEmoji(item) },
                style: {
                  width: '34px',
                  height: '34px',
                  borderRadius: '9px',
                  fontSize: '17px',
                  cursor: 'pointer',
                  background: active ? 'var(--dsw-alias-bg-inverse, #1a1a1a)' : 'transparent',
                  border: active ? '1px solid transparent' : BORDER,
                },
              }, item)
            })),
        ]),

        h('div', { key: 'name' }, [
          h(FieldLabel, { key: 'l', text: '名字' }),
          h('input', {
            key: 'i',
            style: INPUT,
            value: name,
            maxLength: 24,
            placeholder: '比如 小盛·客户成功',
            onChange: function (event) { setName(event.target.value) },
          }),
        ]),

        h('div', { key: 'role' }, [
          h(FieldLabel, { key: 'l', text: '一句话职责' }),
          h('input', {
            key: 'i',
            style: INPUT,
            value: role,
            maxLength: 60,
            placeholder: '比如 负责我名下客户的日常跟进提醒',
            onChange: function (event) { setRole(event.target.value) },
          }),
        ]),

        h('div', { key: 'desc' }, [
          h(FieldLabel, { key: 'l', text: '工作说明' }),
          h('textarea', {
            key: 't',
            style: Object.assign({}, INPUT, { minHeight: '96px', resize: 'vertical', lineHeight: 1.6 }),
            value: instructions,
            maxLength: 2000,
            placeholder: '它每天该做什么、不该做什么、结果怎么给你。写得越具体，干得越准。',
            onChange: function (event) { setInstructions(event.target.value) },
          }),
        ]),

        h('div', { key: 'modules' }, [
          h(FieldLabel, { key: 'l', text: '能用到的能力' }),
          h('div', { key: 'row', style: { display: 'flex', flexWrap: 'wrap', gap: '8px 14px' } },
            MODULE_ORDER.map(function (id) {
              const checked = modules.indexOf(id) !== -1
              return h('label', {
                key: id,
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '13px',
                  cursor: 'pointer',
                },
              }, [
                h('input', {
                  key: 'c',
                  type: 'checkbox',
                  checked: checked,
                  onChange: function () { toggle(id) },
                }),
                h('span', { key: 't' }, MODULE_LABELS[id]),
              ])
            })),
          h('div', {
            key: 'hint',
            style: { fontSize: '11px', color: MUTED, lineHeight: 1.6, marginTop: '6px' },
          }, '勾选会写进员工的工作说明。工具级权限由平台统一管理，这里不做硬隔离。'),
        ]),

        error === ''
          ? null
          : h('div', {
            key: 'error',
            style: { fontSize: '12px', color: '#d4380d' },
          }, error),

        h('div', {
          key: 'footer',
          style: { display: 'flex', justifyContent: 'flex-end', gap: '10px' },
        }, [
          h('button', {
            key: 'cancel',
            type: 'button',
            style: BTN,
            disabled: busy,
            onClick: props.onCancel,
          }, '取消'),
          h('button', {
            key: 'save',
            type: 'button',
            style: primaryStyle(BTN),
            disabled: busy,
            onClick: save,
          }, busy ? '保存中…' : '保存'),
        ]),
      ]))
    }

    /** 侧栏「微盛 SCRM」的主面板：连接状态 + AI 员工 */
    function PanelPage() {
      const ctx = PanelPage.__ctx
      const c = useConnector(ctx)
      const staff = useEmployees()
      const [editing, setEditing] = react.useState(null)
      const [note, setNote] = react.useState('')

      let statusBlock
      if (c.state === 'loading') {
        statusBlock = h('span', { style: { fontSize: '13px', color: MUTED } }, '读取绑定状态…')
      } else if (c.state === 'error') {
        statusBlock = h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center' } }, [
          h('span', { key: 't', style: { fontSize: '13px', color: MUTED } }, '本地服务没连上'),
          h('button', {
            key: 'r',
            type: 'button',
            style: MINI,
            onClick: function () { void c.refresh() },
          }, '重新读取'),
        ])
      } else if (c.state === 'bound') {
        statusBlock = h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } }, [
          h(BoundMark, { key: 'mark' }),
          h('button', {
            key: 'try',
            type: 'button',
            style: MINI,
            onClick: function () {
              const ok = askInSession(ctx, '用微盛 SCRM 查一下我的客户列表')
              if (!ok) setNote('没能拉起会话，请确认当前有可用的工作区。')
            },
          }, '去试试'),
          h('button', {
            key: 'unbind',
            type: 'button',
            style: MINI,
            disabled: c.busy,
            onClick: c.unbind,
          }, '解绑'),
        ])
      } else {
        statusBlock = h('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } }, [
          h('span', { key: 't', style: { fontSize: '13px', color: MUTED } }, '还没绑定微盛账号'),
          h('button', {
            key: 'bind',
            type: 'button',
            style: primaryStyle(MINI),
            disabled: c.busy,
            onClick: c.bind,
          }, c.busy ? '正在打开…' : '去绑定'),
        ])
      }

      const list = staff.items
      let employeesBlock
      if (list === null) {
        employeesBlock = h('div', { style: { fontSize: '13px', color: MUTED } }, '读取员工…')
      } else if (list.length === 0) {
        employeesBlock = h('div', {
          style: {
            padding: '28px',
            borderRadius: '12px',
            border: '1px dashed var(--dsw-alias-border-secondary, rgba(127,127,127,.3))',
            textAlign: 'center',
            fontSize: '13px',
            color: MUTED,
          },
        }, '还没有员工。新建一个，让它替你盯客户、群和商机。')
      } else {
        employeesBlock = h('div', {
          style: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(248px, 1fr))',
            gap: '14px',
          },
        }, list.map(function (employee) {
          return h(EmployeeCard, {
            key: employee.id,
            employee: employee,
            ctx: ctx,
            onEdit: function (item) { setEditing(item) },
            onChanged: function () { void staff.reload() },
            onNote: setNote,
          })
        }))
      }

      return h('div', {
        style: {
          height: '100%',
          overflow: 'auto',
          padding: '28px 32px 48px',
          boxSizing: 'border-box',
          fontSize: '13px',
        },
      }, [
        h('div', { key: 'head', style: { marginBottom: '22px' } }, [
          h('div', {
            key: 't',
            style: { fontSize: '20px', fontWeight: 600, letterSpacing: '-.01em' },
          }, '微盛企微管家 SCRM'),
          h('div', {
            key: 's',
            style: { marginTop: '6px', fontSize: '13px', color: MUTED, lineHeight: 1.6 },
          }, '客户、群、活码交给 AI 员工去盯。绑定一次，之后每个员工都能用。'),
        ]),

        h('div', {
          key: 'status',
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            flexWrap: 'wrap',
            padding: '16px 18px',
            borderRadius: '12px',
            border: BORDER,
            background: SURFACE,
            marginBottom: '26px',
          },
        }, [
          h('div', { key: 'left', style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, [
            h('div', { key: 't', style: { fontSize: '14px', fontWeight: 600 } }, '账号'),
            c.message === ''
              ? null
              : h('div', { key: 'm', style: { fontSize: '12px', color: MUTED, lineHeight: 1.6 } }, c.message),
          ]),
          h('div', { key: 'right' }, statusBlock),
        ]),

        h('div', {
          key: 'staff-head',
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '14px',
          },
        }, [
          h('div', { key: 'l' }, [
            h('div', { key: 't', style: { fontSize: '15px', fontWeight: 600 } }, 'AI 员工'),
            h('div', { key: 's', style: { marginTop: '4px', fontSize: '12px', color: MUTED } },
              '点「开始工作」，它按自己的职责接手。'),
          ]),
          h('button', {
            key: 'new',
            type: 'button',
            style: primaryStyle(MINI),
            onClick: function () { setEditing({}) },
          }, '新建员工'),
        ]),

        employeesBlock,

        staff.error === ''
          ? null
          : h('div', {
            key: 'err',
            style: { marginTop: '12px', fontSize: '12px', color: MUTED },
          }, '员工配置读取失败：' + staff.error),

        note === ''
          ? null
          : h('div', {
            key: 'note',
            style: { marginTop: '14px', fontSize: '12px', color: MUTED },
          }, note),

        editing === null
          ? null
          : h(EmployeeForm, {
            key: 'form',
            initial: editing,
            onCancel: function () { setEditing(null) },
            onSaved: function () {
              setEditing(null)
              void staff.reload()
              setNote('已保存。')
            },
          }),
      ])
    }

    function apply(ctx) {
      DetailButtons.__ctx = ctx
      CardButtons.__ctx = ctx
      PanelPage.__ctx = ctx

      /* 侧栏一级入口 + 对应主面板。两处的 id 与 key 必须一致：
         侧栏点这个 id，布局就把中央面板换成同名 key 的占用者。 */
      try {
        ctx.slots.inject('sidebar.panellist', function () {
          try {
            return ctx.slots.register(
              { name: 'sidebar.panellist', id: 'weisheng-scrm', order: 120, label: '微盛 SCRM' },
              PanelIcon,
            )
          } catch (error) {
            window.console.warn('[weisheng-scrm] 侧栏入口注册失败：', error)
            return function () {}
          }
        })
      } catch (error) {
        window.console.warn('[weisheng-scrm] sidebar.panellist 不可用：', error)
      }

      try {
        ctx.slots.inject('main', function () {
          try {
            return ctx.slots.register({ name: 'main', key: 'weisheng-scrm' }, PanelPage)
          } catch (error) {
            window.console.warn('[weisheng-scrm] 主面板注册失败：', error)
            return function () {}
          }
        })
      } catch (error) {
        window.console.warn('[weisheng-scrm] main 不可用：', error)
      }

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