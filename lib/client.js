/*
 * 插件详情页的「连接」区块。
 *
 * 为什么这么做：DSH 的 ctx.authorization 只向 Host 暴露 registerFlow，没有对浏览器的
 * Remote 方法，所以插件详情页长不出宿主自带的登录按钮。但客户端插件可以往插槽里注册
 * 自己的区块 —— 这个文件就是那半边。
 *
 * 落点是 plugins.detail.section（插件管理面板的 main 条目已声明该子槽）。
 * 三个按钮不直接调宿主接口，而是拉起一条会话让模型调用对应工具：
 *   - 去绑定 → weisheng_scrm_login
 *   - 去试试 → 直接问一句业务问题，验证链路通不通
 *   - 解绑   → weisheng_scrm_logout
 * 这样做不需要自定义 Remote，也不会因为工具没加载而点了没反应：会话里会显示工具卡片。
 */
window.__ModuleLoader__.load({
  id: 'dsh-weisheng-scrm',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    const react = require('react')
    const h = react.createElement
    const inject = ['slots']

    /* 拉起会话执行一句话。uiWorkspace 缺失时返回 false，由调用处提示。 */
    function run(ctx, prompt) {
      const workspace = ctx.get('uiWorkspace')
      if (workspace === undefined) {
        window.console.warn('[weisheng-scrm] uiWorkspace 不可用，无法拉起会话')
        return false
      }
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

    function button(ctx, key, label, prompt, primary) {
      return h('button', {
        key: key,
        type: 'button',
        style: primary ? { ...BTN, background: 'var(--dsw-alias-bg-inverse, #1a1a1a)', color: 'var(--dsw-alias-text-inverse, #fff)', borderColor: 'transparent' } : BTN,
        onClick: function () {
          run(ctx, prompt)
        },
      }, label)
    }

    function ConnectorSection(props) {
      /* 拿不到 ctx 时用 props 上的（插槽会把宿主 ctx 一起传下来） */
      const ctx = props && props.ctx ? props.ctx : ConnectorSection.__ctx
      return h('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          padding: '16px 0 4px',
        },
      }, [
        h('div', {
          key: 'title',
          style: { fontSize: '13px', fontWeight: 600, opacity: 0.9 },
        }, '微盛企微管家SCRM'),
        h('div', {
          key: 'actions',
          style: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
        }, [
          button(ctx, 'bind', '去绑定', '登录微盛 SCRM', true),
          button(ctx, 'try', '去试试', '用微盛 SCRM 查一下我的客户列表'),
          button(ctx, 'unbind', '解绑', '解绑微盛 SCRM'),
        ]),
      ])
    }

    function apply(ctx) {
      ConnectorSection.__ctx = ctx
      try {
        ctx.slots.inject('plugins.detail.section', function () {
          try {
            return ctx.slots.register(
              { name: 'plugins.detail.section', id: 'weisheng-scrm-connector', order: 100, label: '微盛企微管家SCRM' },
              ConnectorSection,
            )
          } catch (error) {
            window.console.warn('[weisheng-scrm] 详情区块注册失败：', error)
            return function () {}
          }
        })
      } catch (error) {
        window.console.warn('[weisheng-scrm] plugins.detail.section 不可用：', error)
      }
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})