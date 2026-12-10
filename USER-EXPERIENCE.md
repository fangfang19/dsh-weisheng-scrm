# 用户实际体验：从装上插件到连上连接器

> 本文基于 DSH 0.2.2-rc.5 真实运行时验证，非推演
> 验证日期：2026-12-10

---

## 一句话概括

**装插件是一次性的，授权必须在对话里说一句话触发，没有任何界面按钮。**

---

## 完整路径

### 第 1 步：装插件（一次性）

打开 DSH，左侧点「插件」，右上角点「添加插件」，贴入：

```
github:fangfang19/dsh-plugin-weisheng-scrm
```

装完滚到最下面「已安装插件」分组，看到「微盛企微管家SCRM」和图标即成功。

**此时工具已经注册好了**，但 MCP 连接停在 `waiting-credentials` 状态 —— 缺 token，连不上。

---

### 第 2 步：授权（必须走对话）

**这是整个体验里最反直觉的一步。**

插件详情页**没有**「登录」按钮，设置页也**没有**。用户必须回到对话，说一句：

> 登录微盛

或者：

> 连接 SCRM
> 重新授权微盛

模型会调用 `weisheng_scrm_login` 工具，此时发生三件事：

1. 弹出系统默认浏览器，打开微盛登录页
2. 用户在页面上确认登录
3. 浏览器跳回 `http://127.0.0.1:33418/oauth/callback`，提示「可以关闭」

回到 DSH，对话里出现「授权完成，SCRM 连接已就绪。」

---

### 第 3 步：开始用

授权写入后，MCP 自动重连（走 `credentials/reference-updated` 事件），工具以 `mcp__weisheng-scrm__*` 形式出现。

之后直接说人话即可：

> 帮我查一下上周新增了几个客户
> 看看张三这个客户的画像

---

## 四种真实场景的返回值（已实测）

| 场景 | 用户说什么 | 工具返回 | 用户看到 |
|---|---|---|---|
| 首次授权 | 「登录微盛」 | `status: authorized` | 授权完成，SCRM 连接已就绪。登录页已在浏览器中打开… |
| 已授权再说一次 | 「登录微盛」 | `status: already-authorized` | 已经授权过了（https://wsmcp.wshoto.com/mcp）。若要重新授权，请在参数里加 force: true。 |
| 强制重授权 | 「重新授权微盛」 | `status: authorized` | 授权完成（重新走了一遍流程） |
| 中途取消 | 关掉浏览器 | `status: cancelled` | 授权没有完成，用户取消了这次登录。需要时再调用一次即可重试。 |

四条路径全部验证通过。

---

## 为什么没有按钮 —— 这是设计限制，不是遗漏

我查了 DSH 全部 340 个 `@deepseek-ai` 包，确认：

| 事实 | 证据 |
|---|---|
| 插件详情页无任何授权引用 | `dsh-plugin-detail/src/` 全文无 `authorization` |
| 插件管理器无授权引用 | `dsh-client-ui-plugin-manager/src/` 全文无 |
| 客户端代码从不调用 `ctx.authorization` | 全仓 `dsh-client-*/src/` 搜索，零命中 |
| `ctx.authorization` 只有 Host 侧方法 | `registerFlow` / `list` / `describe` / `cancel` / `begin`，无 Remote 暴露 |

**对比官方 DeepSeek 账号为什么能显示按钮**：因为它额外暴露了 `ctx.remote.account.startSignIn()` 这个 Remote 方法（`dsh-deepseek-account/src/index.ts:480`），设置页才调得动（`dsh-client-ui-settings-account/src/client/index.ts:233`）。

第三方插件没有这个 Remote 命名空间，所以做不出按钮。

---

## 这个体验的问题在哪

| 问题 | 影响 |
|---|---|
| 用户不知道要「说一句话」 | 装完发现连不上，以为是插件坏了 |
| 「登录微盛」不是唯一说法 | 用户可能说「连一下 SCRM」「授权一下」，模型能否命中取决于工具描述 |
| 缺 token 时无提示 | MCP 停在 `waiting-credentials`，界面上就是个灰的连接状态，不解释为什么 |
| 回调端口固定 33418 | 端口被占用时授权失败，报错不友好 |

### 缓解措施（已做）

工具描述里写全了触发词：

```
Call it when the user asks to sign in, log in, connect, or reconnect
Weisheng SCRM, or when SCRM tool calls report a missing or expired credential.
```

最后半句是关键：**当 SCRM 工具调用报「凭据缺失或过期」时，模型也会主动调它**。这样即使用户一上来就说「查客户」（跳过了授权），模型碰到缺凭据也会自己触发授权。

### 根本解法

见 [DSH-HOST-PATCH.md](./DSH-HOST-PATCH.md)。DSH 补上 `authProvider` 透传后，授权由 transport 层处理，用户首次调用工具时自动走标准 OAuth 挑战，不需要单独说一句话。

---

## 一句话总结给用户

> 装上插件后，在对话里说「登录微盛」，浏览器会弹出登录页，登完就能用了。以后换账号或凭据过期，说「重新授权微盛」。
