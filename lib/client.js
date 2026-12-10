/*
 * 插件详情页的「连接」区块。
 *
 * 为什么这么做：DSH 的 ctx.authorization 只向 Host 暴露 registerFlow，没有对浏览器的
 * Remote 方法，所以插件详情页长不出宿主自带的登录按钮。但客户端插件可以往插槽里注册
 * 自己的区块 —— 这个文件就是那半边。
 *
 * 落点是 plugins.detail.badge：详情页标题行右侧，按钮就在插件名旁边，不用滚到底部。
 * 试过但不可用的位置：
 *   - plugins.item（列表卡片描述位）：能渲染，但被卡片整体点击的透明层盖住，点不动。
 *   - plugins.detail.actions（详情页右上角）：官方按条目 id 过滤，第三方插件匹配不上。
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

    /* 详细页标题行右侧的徽标位：放三个小按钮，位置在插件名旁边，不用滚到底部 */
    function TitleActions(props) {
      const ctx = (props && props.ctx) || TitleActions.__ctx
      return h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, [
        button(ctx, 'bind', '去绑定', '登录微盛 SCRM', true),
        button(ctx, 'try', '去试试', '用微盛 SCRM 查一下我的客户列表'),
        button(ctx, 'unbind', '解绑', '解绑微盛 SCRM'),
      ])
    }

    function apply(ctx) {
      TitleActions.__ctx = ctx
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