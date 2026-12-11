# 微盛企微管家SCRM · dsh-weisheng-scrm

把微盛企微管家SCRM 接进 DeepSeek Harness。装上之后，Agent 能直接查客户、客户群、标签、群发记录、跟进记录，不需要来回切系统。

## 它做了什么

在 DSH 里挂载微盛官方的 MCP 端点，并把 OAuth 登录接进 DSH 的授权体系。

底层能力由微盛的 MCP 服务（`wsmcp.wshoto.com`）提供，本插件负责四件事：

- 随插件安装/卸载自动挂载/移除 MCP 服务器
- 用 DSH 官方的 authorization 机制完成 OAuth 登录，token 交给 DSH 凭据服务保管
- 注册 `weisheng_scrm_login` 工具，在对话里说「登录微盛」即可触发授权
- 把连接器自带的 SKILL.md 注册成 DSH 技能，让模型知道 `check-identity → fetch-url → list-apis → fetch-api-doc → call-api` 的调用规矩

装好并授权后，工具以 `mcp__weisheng-scrm__<工具名>` 的形式暴露给模型。

## AI 员工（1.4.0）

侧栏会多一个「微盛 SCRM」入口，点开是一个工作台：上面是账号状态（去绑定 / 去试试 / 解绑），下面是 AI 员工。

员工不用自己拼提示词，面板上「新建员工」填四件事：名字、一句话职责、工作说明、能用到的能力。保存后点「开始工作」，它按自己的职责接手，开场委托会填进输入框，回车即开始。

内置三个可直接用的员工：客户成功、销售助理、私域运营。

员工配置存在 `~/.dsh/weisheng-scrm/employees.json`，纯 JSON，可以备份、可以手改、删了会重新生成三个内置模板。

两点先说清：

- 能力勾选会写进员工的工作说明，**不是**工具级权限。DSH 的 MCP 管理器按整台服务器启停，单个工具无法禁用。
- 员工不是各自独立的 Agent 预设，而是「一个通用预设 + 一份配置」。这样插件升级不会因为预设数量变动而失效。

## 安装

### 图形界面（推荐）

打开 DSH，左侧点「插件」，右上角点「添加插件」，把下面这行贴进输入框，点「安装」：

```
github:fangfang19/dsh-weisheng-scrm
```

装完滚到页面最下面的「已安装插件」分组，看到「微盛企微管家SCRM」就是成功了。

### 命令行

从 GitHub 装（直接取源码，无需构建）：

```sh
dsh plugin --profile <profile名> add github:fangfang19/dsh-weisheng-scrm
```

生产环境建议钉住 commit，避免上游推送后静默变更：

```sh
dsh plugin --profile <profile名> add github:fangfang19/dsh-weisheng-scrm#<40位commit>
```

> 如果报 `ERR_PNPM_EIO`，先看 `echo $NODE_OPTIONS` 有没有输出。某些 IDE 或沙箱环境会往这个变量里注入 Node 前置脚本，拦掉 pnpm 的符号链接操作。在前面加 `env -u NODE_OPTIONS` 重跑即可。

从 npm 装（npm 上架后可用）：

```sh
dsh plugin --profile <profile名> add dsh-weisheng-scrm
```

从本地目录装（开发调试）：

```sh
dsh plugin --profile <profile名> add /path/to/dsh-weisheng-scrm
```

从打包文件装（离线分发）：

```sh
dsh plugin --profile <profile名> add ./dsh-weisheng-scrm-1.3.0.tgz
```

安装后先验证插件行是否被正确组装，再启动：

```sh
dsh --profile <profile名> --dump-config | grep -A2 weisheng-scrm
```

应能看到 `# == dsh-weisheng-scrm` 层标记与 `id: weisheng-scrm` 行。

> 需要 host 侧挂载了 `mcp-manager` 的 profile（官方 `web` / `desktop` 都带）。只用 `dsh plugin` 新建的空 profile 基于 base，不含 MCP 管理器。
>
> 本包不解压即用：`lib/index.js` 是已构建的纯 JS，仓库里直接带着，因此 Git 安装不会触发 `prepare` 构建，也就不需要往 profile 的 `pnpm-workspace.yaml` 加 `allowBuilds`。

## 授权

DSH 的 MCP 客户端只接受静态 `url` + `headers`，没有把 MCP SDK 的 `authProvider` 透传给 transport。所以这个端点必须拿到 token 才能连上，而 token 得由插件自己取。

本插件把授权做成一个模型可调用的工具。在对话里说「登录微盛」或「重新授权 SCRM」，模型会调用 `weisheng_scrm_login`，流程是：

1. 自动发现微盛的授权服务（RFC 9728 / RFC 8414，并做动态客户端注册）
2. 打开系统默认浏览器，你在页面上确认登录
3. 授权后浏览器自动跳回本地回调页 `127.0.0.1:33418`，页面提示「可以关闭」
4. 回到 DSH，MCP 状态变为已连接，工具列表出现 `mcp__weisheng-scrm__*`

如果浏览器没有自动弹出，工具结果里会带上完整授权链接，复制到浏览器打开即可。

凭证落在 DSH 凭据服务里，插件不读取、不打印、不落盘任何 token。

> 这一步理论上该由宿主做。DSH 补上 `authProvider` 透传后，本插件里的 OAuth 代码可以整段删掉，详情见 [DSH-HOST-PATCH.md](./DSH-HOST-PATCH.md)。

### 凭证是怎么存的

授权完成后会写两处：

| 位置 | 内容 | 用途 |
|---|---|---|
| 凭据记录 `weisheng-scrm/mcp-oauth` | 完整 grant（含 refresh token、client 注册信息、`issued_at`、`expires_at`） | 续期依据，也是「你获得了哪些授权」的痕迹 |
| 凭据引用 `WEISHENG_SCRM_MCP_TOKEN` | access token | MCP 行的 `Authorization` 头引用它 |

分成两处是必须的：DSH 的 MCP 客户端只能展开 `${credential:REF}` 引用，读不到按 `<scope>/<id>` 寻址的记录。插件负责在中间桥接。

### token 会过期，插件自己续

微盛的 access token 只有 **3599 秒**（约 1 小时）。插件在启动时补一次，之后每 5 分钟检查一次，剩余不足 1 分钟就用 `refresh_token` 静默换新，换完再让 MCP 重连一次，用户全程无感。

几个实现上的细节：

- 服务端会**轮换** `refresh_token`，所以每次续期都把新值写回记录，否则下次续期就没得用了
- 记录里存 `issued_at` / `expires_at`，才能判断「还剩多久」；老版本记录没有这两个字段，按「未知」处理并触发一次刷新
- 续期失败但旧 token 还没确定过期时，先用旧的顶着，不阻断连接
- 真过期且续期失败，`weisheng_scrm_login` 的返回会写明「已过期」，此时才需要用户重新登录

想手动查状态或强制重来，在对话里说「看看 SCRM 授权还剩多久」或「重新授权微盛」，模型会调用 `weisheng_scrm_login`（加 `force: true` 走完整授权）。

## 配置项

| 字段 | 默认值 | 说明 |
|---|---|---|
| `endpoint` | `https://wsmcp.wshoto.com/mcp` | MCP 端点。只有测试环境才需要改 |
| `enabled` | `true` | 设为 `false` 可临时停用，保留插件不卸载 |
| `toolCallTimeoutMs` | `120000` | 工具调用超时 |

在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
- id: weisheng-scrm
  config:
    toolCallTimeoutMs: 180000
```

## 能做什么

装上并授权后，以下这类请求会命中 SCRM 的工具：

- 查某位客户的基本信息、标签、跟进记录
- 查客户群列表、群成员、群活跃情况
- 查群发任务与送达情况
- 查活码、营销素材
- 查会话存档、商机、汇报、客户日程

具体可用工具清单取决于当前授权下开放的接口，可在 DSH 的工具列表里查看。

## 设计说明

**为什么保持 MCP 形态，不把接口重写成 cordis 工具。**

SCRM 的开放接口有几百个且持续演进。逐个重写成 DSH 原生工具，意味着每次接口变更都要改插件，而且很难跟上。让底层保持 MCP、插件只做挂载与授权托管，是可持续的接法。

代价是多一层服务调用。收益是上游更新时插件不用改。

**为什么自己实现 OAuth flow，而不是在 header 里塞静态 token。**

静态 token 需要用户手工去后台生成、再手工贴进来，换人就失效，也没法自动刷新。

DSH 的 MCP 客户端只支持静态 `url` + `headers`，不暴露 MCP SDK 的 `authProvider`。但 DSH 提供了 `ctx.authorization` 这套交互 seam：它负责「把用户带到授权页、等回调」，不负责 token 交换。所以插件用 `ctx.authorization.begin()` 承接触发与等待，用 MCP SDK 的 `startAuthorization` / `exchangeAuthorization` 完成发现、注册、PKCE 和换取 token，再把结果写进 DSH 凭据服务。

分工是清楚的：交互归宿主，协议归 SDK，插件只做桥接。

**为什么不依赖第三方 npm 包。**

`mcp-server-weisheng-scrm` 是第三方维护的包，走 App Key 鉴权、打 `open.wshoto.com`，与官方 `wsmcp.wshoto.com` 不是同一条链路。本插件直接对接官方端点，不自建中间层。

## 兼容性

- DSH `>= 0.2.2-rc.1`（`engines.dsh` 声明）
- Node.js `>= 18`
- 需要能访问 `wsmcp.wshoto.com`
- 需要 profile 挂载 `mcp-manager`（官方 web / desktop 默认带）

## 边界

- 本插件不包含 SCRM 的业务逻辑，也不缓存任何数据。所有查询实时打到 SCRM 接口。
- 权限边界由微盛侧的授权决定。插件无法绕过租户隔离或字段级权限。
- 回调监听固定在本机 `127.0.0.1:33418`，端口被占用时授权会失败。
- 不包含任何真实客户数据。

## License

MIT
