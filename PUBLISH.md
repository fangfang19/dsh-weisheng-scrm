# 发布指引 · dsh-plugin-weisheng-scrm

这份文档说明这个插件能发到哪、各自怎么发、以及每个渠道的前置条件。**当前所有产物已就绪，GitHub 与 npm 都还没推**——等你确认。

> 已决事项：走个人号 `fangfang19`，无官方组织号。首发版本 `1.1.0` 正式版。范围只含 SCRM 这一个连接器。

---

## 先说清楚一件事：deepseek.stream 不是官方平台

这点必须先讲，因为它会影响渠道优先级。

| 判断依据 | 结论 |
|---|---|
| 域名注册 | `deepseek.stream` 注册于 **2026-08-24**，注册商 Cloudflare，NS 也是 Cloudflare。`deepseek.com` 是 2000 年注册、NS 指向 DNSPod——**两个域名注册主体、注册商、NS 全都不同** |
| 官方包内检索 | 在 `@deepseek-ai/dsh` 0.2.2-rc.5 的 `docs/`、`README.md`、`README.zh.md` 里全文搜索 `deepseek.stream`，**零命中** |
| 官方市场机制 | 官方 `@deepseek-ai/dsh-plugin-market` 的 `indexes` 配置项是 `Volatile<string[]>`，注释写明「Settings 和 setIndexes 写入」——**官方市场不自带任何默认索引地址，全靠用户自己添加** |
| 社区自述 | 第三方博客在介绍对接该站的客户端插件时明确写：「社区站点与 DeepSeek / 幻方无官方从属关系，不宜等同于『官方应用商店』本身」 |

**所以：deepseek.stream 是社区运营的第三方插件市场**，不是 DeepSeek 官方。它和 `dsh-plugin.org`、`dshplugin.store`、`deepshplugins.com` 是同一性质的东西。

官方真实存在的是**机制**不是站点：官方提供 `dsh-plugin-market` 这个插件市场读取器 + 一套索引 JSON 规范（`format: 1`），至于索引托管在哪，由发布者自己决定。

> 顺带纠正一个容易搞混的点：SkillHub（skillhub.cn）也是第三方，且它**只从 GitHub 仓库同步**，没有上传插件包的入口。所以「传到 skillhub」这条路对 DSH 插件包走不通——但反过来，**一旦你的 GitHub 仓库打上 `dsh-plugin` topic，skillhub 和其余几个扫描站会自己收录**。

---

## 本次选定的渠道：GitHub（不走 npm）

原因很直接：npm 密码找不回来，而 GitHub 已经登录可用（`fangfang19`，token 含 `repo` 权限）。官方文档明确写了「Publishing to a registry is not required — users can install straight from a git host」，GitHub 是一条正规安装路径，不是将就。

| 渠道 | 状态 | 用户怎么装 |
|---|---|---|
| **GitHub** | ← 本次走这条 | `dsh plugin add github:fangfang19/dsh-plugin-weisheng-scrm` |
| npm | 搁置（密码问题） | 之后找回密码可补发，包名已确认未被占用 |
| 自建索引 JSON | 可选 | 需要 npm 或 GitHub 作为实际来源 |
| 第三方市场 | 可选 | 与 GitHub 互补，传 zip 即可 |

npm 这条以后补上也不冲突：GitHub 与 npm 是并列的两种安装来源，不互斥。等密码找回，可以照本文件下面「渠道 1 · npm」那一节操作，版本号继续用 1.1.1 或 1.2.0。


---

## 产物清单（已生成，未上传）

```
dist/
├── dsh-plugin-weisheng-scrm-1.1.0.tgz   7.9 KB   npm 发布用
└── dsh-plugin-weisheng-scrm-1.1.0.zip   11 KB    第三方市场用（顶层带同名目录）
```

zip 内结构：

```
dsh-plugin-weisheng-scrm/
├── plugin.json          市场元数据
├── dsh.plugin.json      同内容副本，供另一套读取器
├── package.json         npm 元数据 + dsh.bundle 契约
├── lib/index.js         插件本体
├── patches/bundle.yaml  装载切片
├── README.md            详情页正文
└── LICENSE
```

重新打包（改了代码之后）：

```sh
cd dsh-plugin-weisheng-scrm
node scripts/prepublish-check.mjs --pack
```

自检不过会直接拒绝打包。当前状态：**29 项全过，0 失败 0 提醒**。

---

## 渠道 1 · npm

### 前置条件

- npm 账号（发布 `dsh-plugin-*` 不需要 scope，直接用包名）
- 已检查包名可用：`dsh-plugin-weisheng-scrm` 当前在 registry 上**不存在**，可以用

### 步骤

```sh
cd dsh-plugin-weisheng-scrm
npm login                              # 或 npm config set //registry.npmjs.org/:_authToken=xxx
npm publish --access public --dry-run  # 先空跑一次，确认只有 7 个文件
npm publish --access public
```

### 发布后验证

```sh
npm view dsh-plugin-weisheng-scrm version
dsh plugin --profile <profile> add dsh-plugin-weisheng-scrm
```

### 注意

- `files` 白名单已限定为 `lib/ patches/ plugin.json dsh.plugin.json README.md LICENSE`，不会把 `node_modules` 或 lock 文件带上去
- `@modelcontextprotocol/client` 在 `dependencies`，安装时会一起装（这是对的，官方 `dsh-mcp-client` 也这么做）
- 三个 `@deepseek-ai/*` 都在 `peerDependencies` 且标了 optional，**不会**装出第二份 cordis

---

## 渠道 1 · GitHub + topic（本次走这条）

### 为什么这条路能行

官方文档原文：「Publishing to a registry is not required — users can install straight from a git host」。GitHub 是官方认可的安装来源，不是临时方案。

### 官方文档特别提醒的一个坑，本插件已经绕开

> A git install fetches **sources, not built artifacts**: nothing runs your `build` script, so a TypeScript package arrives without its `lib/` output and fails to load.

也就是说，TS 项目走 Git 安装会因为缺 `lib/` 产物直接加载失败，得让作者提供 `prepare` 脚本，再让用户在 profile 的 `pnpm-workspace.yaml` 里加 `allowBuilds` 白名单才肯跑——而那个白名单等于「允许在装的时候执行任意代码」。

**本插件不受影响**：`lib/index.js` 是手写的纯 JS 且已入库，没有构建步骤。`dependencies` 里只有 `@modelcontextprotocol/client`（普通 npm 依赖，pnpm 照常安装，不需要构建许可）。

### 已完成的本地准备

| 项 | 状态 |
|---|---|
| `git init` | ✓ |
| 提交身份 | `fangfang19` / `225168928+fangfang19@users.noreply.github.com` |
| 首个 commit | `1e48e44` |
| 入库文件 | 10 个（不含 node_modules / lock / dist） |

仓库结构的做法：**`dsh-plugin-weisheng-scrm` 目录本身就是仓库根**，不做 monorepo。这样 `github:fangfang19/dsh-plugin-weisheng-scrm` 直接指向包含 `package.json` 的根，不需要 `#path:` 子目录语法。

### 剩余步骤（等你确认后执行）

```sh
# 1. 建公开仓库（gh 已登录 fangfang19，token 含 repo 权限）
gh repo create dsh-plugin-weisheng-scrm --public \
  --description "微盛企微管家 SCRM 的 DeepSeek Harness 插件"

# 2. 推代码
git remote add origin https://github.com/fangfang19/dsh-plugin-weisheng-scrm.git
git branch -M main
git push -u origin main

# 3. 打 topic（社区扫描站的入口）
gh repo edit fangfang19/dsh-plugin-weisheng-scrm \
  --add-topic dsh-plugin,dsh-plugin-mcp,wecom,scrm,mcp,oauth

# 4. 打 tag，锁定可复现版本
git tag v1.1.0 && git push origin v1.1.0
```

### 打完 topic 的连带效果

`dsh-plugin.org`、`dshplugin.store`、`deepshplugins.com`、skillhub.cn 这类站点扫的就是 GitHub 的 `dsh-plugin` topic。**打完不用挨个去提交，几天内会被自动收录**。这等于一次动作上多个市场。

### 安装验证

```sh
# 不钉版本（跟最新）
dsh plugin --profile <profile> add github:fangfang19/dsh-plugin-weisheng-scrm

# 钉 commit（推荐，防上游静默变更）
dsh plugin --profile <profile> add github:fangfang19/dsh-plugin-weisheng-scrm#1e48e4441ec09e96acf71031fc9a1f3d34034500
```

---

## 渠道 2 · npm（本次搁置，密码找回后可补）

> 搁置原因：npm 账号密码不记得。包名 `dsh-plugin-weisheng-scrm` 已确认在 registry 上未被占用，随时可用。GitHub 与 npm 是并列来源，之后补发不冲突。


---

## 渠道 3 · 自建索引 JSON（官方机制）

这是官方 `dsh-plugin-market` 认的格式。托管在 GitHub Pages 上就够。

`market/index.json`：

```json
{
  "format": 1,
  "title": { "zh": "微盛 SCRM 插件", "en": "Weisheng SCRM Plugins" },
  "plugins": [
    {
      "name": "dsh-plugin-weisheng-scrm",
      "title": { "zh": "微盛企微管家 SCRM", "en": "Weisheng SCRM" },
      "description": { "zh": "把微盛企微管家 SCRM 的 MCP 端点接进 DSH，走 OAuth 授权" },
      "homepage": "https://github.com/fangfang19/dsh-plugin-weisheng-scrm",
      "repository": { "url": "https://github.com/fangfang19/dsh-plugin-weisheng-scrm", "directory": "." },
      "metadata": { "category": "tools", "keywords": ["wecom", "scrm", "mcp", "oauth"] },
      "versions": [
        {
          "version": "1.1.0",
          "publishTimestamp": 0,
          "source": { "type": "npm", "url": "https://registry.npmjs.org" },
          "engines": { "dsh": ">=0.2.2-rc.1" }
        }
      ]
    }
  ]
}
```

`publishTimestamp` 要填真实的 Unix 秒。生成用：

```sh
date +%s
```

校验器会强制几条：`format` 必须是 1、`title.en` 必须有、`name` 必须是合法 npm 包名、`version` 精确 SemVer、`publishTimestamp` 是整数秒、Git 来源的 commit 必须是 40 位小写 hex。

> 注意：索引 URL 不能带凭据或 fragment，必须是静态托管的 HTTPS、返回 2xx、不重定向。

用户在 DSH 里加索引：

```
设置 → 插件 → 发现 → 添加索引 URL
```

前提是 profile 挂载了 `@deepseek-ai/dsh-plugin-market-bundle`（官方 desktop 构建带）。

---

## 渠道 4 · deepseek.stream 等第三方市场

如果只是想要曝光，可以传。规则（从已上架插件的公开文档归纳）：

| 项 | 要求 | 本插件状态 |
|---|---|---|
| 格式 | 只收 `.zip` | ✓ |
| 顶层 | 单层同名目录（`dsh-plugin-weisheng-scrm/`） | ✓ |
| `plugin.json` | 必须有，缺了会退化成按文件名猜元数据 | ✓ 已补 |
| 版本号 | `package.json` 与 `plugin.json` 一致 | ✓ 都是 1.1.0 |
| `category` | 官方 8 类之一 | ✓ `tools` |
| `platform` | `all` / `desktop-exe` / `linux` / `web` | ✓ `all` |
| `harnessVersion` | 别写 `>=1.0.0`，会被 0.x 容器拒绝 | ✓ `>=0.2.2-rc.1` |

上传入口是站内的 upload 页。**上传后元数据会进他们的库，且没有撤回入口**，所以如果要传，建议先在 npm 发好——否则用户点了安装，来源指向一个不存在的 npm 包会失败。

---

## 顺序建议

1. **GitHub 推仓库 + 打 topic**（本次）—— 装得上，且社区扫描站自动收录
2. npm 补发（密码找回后）—— 加一条更短的安装命令
3. 自建索引 —— 只有在想给客户「一键发现」入口时才需要
4. 第三方市场传 zip —— 纯曝光，可选

---

## 已决事项与待确认事项

### 已决（你已确认）

| 项 | 决定 |
|---|---|
| 账号归属 | 个人号 `fangfang19`，无官方组织号 |
| 仓库名 | `dsh-plugin-weisheng-scrm` |
| 发布范围 | 只发 SCRM 这一个连接器 |
| 版本号 | `1.1.0` 正式版 |
| 渠道 | GitHub 优先，npm 搁置 |

### 待确认

1. **是否公开仓库** —— 公开后任何人装了都能连 `wsmcp.wshoto.com`（没授权进不去）。这个链路能接受吗
2. **`weisheng-chat-archive` 要不要一起** —— 两个连接器端点相同（都是 `wsmcp.wshoto.com/mcp`），但工具集和场景不同。合成一个插件还是拆两个
3. **`gh repo create` 前请给一句话确认** —— 建公开仓库 + push 是外发动作，我不会自己动手

---

## 已核对的事实（避免后续踩坑）

- `mcp-server-weisheng-scrm@0.0.7` 是**第三方包**（maintainer `xiaochao008`，无 repository，打 `open.wshoto.com`），与官方 `wsmcp.wshoto.com` 不是同一条链路。本插件不依赖它。
- 回调监听固定 `127.0.0.1:33418`，不是 `localhost`——写 `localhost` 在 macOS 上可能解析到 `::1` 导致回调收不到。
- 授权写两处存储：记录 `weisheng-scrm/mcp-oauth`（完整 grant）+ 引用 `WEISHENG_SCRM_MCP_TOKEN`（access token）。必须双写，因为 DSH 的 MCP 客户端只能展开 `${credential:REF}`，读不到按 `<scope>/<id>` 寻址的记录。
- `patches/bundle.yaml` 必须用 `- insert:`，裸 `- id:` 在条目不存在时会被**静默丢弃**（`failOnStartupError` 默认 false），表现为「装上了但没生效」。
- Git 安装取的是**源码不是构建产物**，TS 项目必须带 `prepare` 脚本且用户要开 `allowBuilds` 才能装。本插件是纯 JS 且 `lib/` 已入库，无此问题。
- `@modelcontextprotocol/client@2.2.0` 在 npm 上确实存在（最新是 2.5.0，锁 2.2.0 是为了对齐官方 `dsh-mcp-client` 已验证的版本）。

---

## 发布记录（2026-12-10）

### 已完成

| 动作 | 结果 |
|---|---|
| 建公开仓库 | https://github.com/fangfang19/dsh-plugin-weisheng-scrm |
| 推 main 分支 | ✓ commit `dbae6cb` |
| 打 topics | `dsh-plugin` `dsh-plugin-mcp` `mcp` `oauth` `scrm` `wecom` |
| 打 tag | `v1.1.0` |
| 远端文件 | 10 个，与本地一致 |

### 实测验证

**① 克隆完整性**：`git clone` 后 10 个文件齐全，`package.json` 字段正确（`main: lib/index.js`、`dsh.bundle.patch: patches/bundle.yaml`、`dependencies: @modelcontextprotocol/client`）。

**② 依赖安装**：`npm install --omit=dev` 成功，`node_modules/@modelcontextprotocol/{client,core}` 就位。

**③ 模块加载**：`import('lib/index.js')` 成功，`name=weisheng-scrm`、`inject=[mcpManager,credentials,authorization]`、`apply` 是函数。

**④ 契约测试**：14/14 通过。覆盖注册行为、端点、Authorization 头指向凭据引用、expandTemplates、超时默认值、OAuth flow key/label/methods、run 是函数、enabled=false 跳过、自定义 endpoint 生效。

**⑤ 装载层组装**：`dsh --profile demo --dump-config` 输出正确：

```
# == dsh-plugin-weisheng-scrm
- id: weisheng-scrm
  name: dsh-plugin-weisheng-scrm
```

### 未能在本机跑通的一步

`dsh plugin --profile <name> add github:fangfang19/dsh-plugin-weisheng-scrm` 在**本机 WorkBuddy 会话里**失败，报 `ERR_PNPM_EIO`。

**根因（已确证）**：WorkBuddy 会话往 `NODE_OPTIONS` 里注入了 `--require .../node-language-shim.cjs`，这个 shim 拦截了 `symlink` 系统调用，而 pnpm 靠符号链接组织 `node_modules`。

决定性验证——同一条命令，只做 `env -u NODE_OPTIONS` 一个改动：

```sh
# 有 NODE_OPTIONS（WorkBuddy 会话默认）→ 失败
pnpm add github:fangfang19/dsh-plugin-weisheng-scrm
#   Packages: +14
#   ERR_PNPM_EIO No such file or directory (os error 2)

# 去掉 NODE_OPTIONS → 成功
env -u NODE_OPTIONS pnpm add github:fangfang19/dsh-plugin-weisheng-scrm
#   Packages: +14
#   Progress: resolved 14, reused 0, downloaded 14, added 14, done
#   Done in 33.5s using pnpm v10.32.1
```

所以：**不是 pnpm 版本问题，不是插件问题，也不是 GitHub 问题**，是 WorkBuddy 沙箱的 Node 注入。普通用户在自己的终端里跑不会有这个变量，`dsh web` 也不会往子进程传它。

补充确认：`dangerouslyDisableSandbox: true` 无效，因为 shim 是通过 `NODE_OPTIONS` 挂在 Node 进程上的，与命令沙箱无关。

### 界面安装是同一条路

DSH 插件页右上角的「添加插件」完全支持 Git 地址，实测走的就是 `pnpm add github:...`。源码依据 `dsh-plugin-manager/src/install-spec.ts`：

```js
const GIT_SHORTHAND = /^(?:github|gitlab|bitbucket|gist):/i
const HOSTED_REPOSITORY_URL = /^https?:\/\/[^/]+\/[^/]+\/[^/#]+(?:\.git)?(?:#.*)?$/i
```

三种写法都认：`github:owner/repo`、`https://github.com/owner/repo`、`git+https://...`。

因此本机的界面安装同样会撞上 `ERR_PNPM_EIO`（底层同一个 pnpm），**用户自己的机器上不会**。

### 在你自己终端里装（不含 WorkBuddy 沙箱）

```sh
dsh plugin --profile <你的profile> add github:fangfang19/dsh-plugin-weisheng-scrm
```

如果也报 `ERR_PNPM_EIO`，先看 `echo $NODE_OPTIONS` 有没有输出。有输出就在前面加 `env -u NODE_OPTIONS`：

```sh
env -u NODE_OPTIONS dsh plugin --profile <你的profile> add github:fangfang19/dsh-plugin-weisheng-scrm
```

如果报 `allowBuilds`，本插件不需要构建，直接在 profile 的 `pnpm-workspace.yaml` 加：

```yaml
allowBuilds:
  dsh-plugin-weisheng-scrm: true
```

（理论上不会走到这一步，因为 `package.json` 里没有 `prepare` / `postinstall` 脚本。）
