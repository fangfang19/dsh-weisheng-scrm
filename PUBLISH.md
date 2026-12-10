# 发布指引 · dsh-plugin-weisheng-scrm

这份文档说明这个插件能发到哪、各自怎么发、以及每个渠道的前置条件。**当前所有产物已就绪，但一个都还没上传**——等你确认。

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

> 顺带纠正一个容易搞混的点：SkillHub（skillhub.cn）也是第三方，且它**只从 GitHub 仓库同步**，没有上传插件包的入口。所以「传到 skillhub」这条路对 DSH 插件包走不通。

---

## 四个渠道，按推荐度排序

| # | 渠道 | 性质 | 需要什么 | 用户怎么装 |
|---|---|---|---|---|
| 1 | **npm** | 官方认可的主分发方式 | npm 账号 + `dsh-plugin` keyword | `dsh plugin add dsh-plugin-weisheng-scrm` |
| 2 | **GitHub + topic** | 官方认可的发现方式之一 | 仓库 + 打 `dsh-plugin` topic | `dsh plugin add github:wshoto/dsh-plugin-weisheng-scrm` |
| 3 | **自建索引 JSON** | 官方规定的市场格式 | 一个 HTTPS 静态托管 | DSH 设置里加索引 URL |
| 4 | deepseek.stream 等第三方市场 | 社区站 | 注册账号 + 传 zip | 站内点安装，实际仍走 npm/git |

第 1、2 项是官方文档里明确写的分发方式。第 3 项是官方机制的正规用法。第 4 项属于「社区帮你做曝光」，可有可无。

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

## 渠道 2 · GitHub + topic

### 前置条件

- 一个公开仓库
- 仓库 topic 打上 `dsh-plugin`（这是社区市场扫描的入口，也是官方认可的分类标记）

### 建议的仓库结构

单插件一个仓库，根目录就是插件内容：

```
dsh-plugin-weisheng-scrm/     ← 仓库根
├── plugin.json
├── dsh.plugin.json
├── package.json
├── lib/index.js
├── patches/bundle.yaml
├── scripts/prepublish-check.mjs
├── README.md
├── LICENSE
└── .gitignore                ← 排除 node_modules / dist
```

### 步骤

```sh
git init
git add -A
git commit -m "feat: 微盛企微管家 SCRM 的 DSH 插件 v1.1.0"
git remote add origin git@github.com:wshoto/dsh-plugin-weisheng-scrm.git
git push -u origin main
```

然后在 GitHub 仓库设置里加 topics：`dsh-plugin`、`dsh-plugin-mcp`、`wecom`、`scrm`。

打完 topic 后，`dsh-plugin.org`、`dshplugin.store` 这类自动扫描站会在几天内收录（它们扫的就是这个 topic）。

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
      "homepage": "https://github.com/wshoto/dsh-plugin-weisheng-scrm",
      "repository": { "url": "https://github.com/wshoto/dsh-plugin-weisheng-scrm", "directory": "." },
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

如果目标是「让人真的能装上」，按这个顺序：

1. **npm publish** —— 这一步做完，`dsh plugin add dsh-plugin-weisheng-scrm` 就能用了，分发闭环成立
2. **GitHub 推仓库 + 打 topic** —— 社区扫描站会自动收录，等于免费上好几个市场
3. 自建索引 —— 只有在你想给客户一个「一键发现」入口时才需要
4. 第三方市场传 zip —— 纯曝光，可选

如果目标是「先内部试用」，那**只做 1 就够**，甚至可以先 `npm publish` 一个 `1.1.0-internal.0` 的预发布版本。

---

## 上传前需要你确认的事

以下每一条我都会等你答复再动：

1. **npm 账号归属** —— 用个人号还是微盛的企业 org？如果走 org，包名要改成 `@wshoto/dsh-plugin-weisheng-scrm`，`plugin.json` 的 `id` 和 `patches/bundle.yaml` 的包名要跟着改
2. **GitHub 仓库位置** —— `wshoto` 组织下开新仓库？仓库名用什么
3. **是否公开** —— 公开发布意味着任何人装了都能连 `wsmcp.wshoto.com`，但没授权进不去。这个链路你能接受吗
4. **`weisheng-chat-archive` 要不要一起** —— 两个连接器端点相同（都是 `wsmcp.wshoto.com/mcp`），但工具集和场景不同。合成一个插件还是拆两个
5. **版本号** —— 首发直接 `1.1.0`，还是先出 `1.1.0-beta.1` 小范围试

---

## 已核对的事实（避免后续踩坑）

- `mcp-server-weisheng-scrm@0.0.7` 是**第三方包**（maintainer `xiaochao008`，无 repository，打 `open.wshoto.com`），与官方 `wsmcp.wshoto.com` 不是同一条链路。本插件不依赖它。
- 回调监听固定 `127.0.0.1:33418`，不是 `localhost`——写 `localhost` 在 macOS 上可能解析到 `::1` 导致回调收不到。
- 授权写两处存储：记录 `weisheng-scrm/mcp-oauth`（完整 grant）+ 引用 `WEISHENG_SCRM_MCP_TOKEN`（access token）。必须双写，因为 DSH 的 MCP 客户端只能展开 `${credential:REF}`，读不到按 `<scope>/<id>` 寻址的记录。
- `patches/bundle.yaml` 必须用 `- insert:`，裸 `- id:` 在条目不存在时会被**静默丢弃**（`failOnStartupError` 默认 false），表现为「装上了但没生效」。
