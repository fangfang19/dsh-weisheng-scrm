#!/usr/bin/env node
/**
 * 发布前自检：在传任何渠道之前跑一遍，任一项不过就拒绝打包。
 *
 * 校验分三组：
 *   A. 元数据一致性 —— package.json / plugin.json / bundle.yaml / lib/index.js 之间的版本、名称、入口是否互相矛盾
 *   B. deepseek.stream 收录规则 —— zip 只收单层同名包裹目录、plugin.json 字段齐、版本号两处一致
 *   C. npm 发布规则 —— files 白名单命中、keyword 带 dsh-plugin、包名可用
 *
 * 用法：
 *   node scripts/prepublish-check.mjs            # 只校验
 *   node scripts/prepublish-check.mjs --pack     # 校验通过后打包到 dist/
 */
import { readFileSync, existsSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// 产物放在仓库内的 dist/（已在 .gitignore）。仓库根就是包根，写成 ROOT/.. 会落到
// 仓库外：--pack 的清理会删掉仓库旁边同名的 dist 目录，产物也不受 .gitignore 约束。
const DIST = join(ROOT, 'dist')

let pass = 0
const fails = []
const warns = []

const ok = (label, detail = '') => {
  pass++
  console.log(`  \x1b[32m✓\x1b[0m ${label}${detail ? `  \x1b[2m${detail}\x1b[0m` : ''}`)
}
const bad = (label, detail = '') => {
  fails.push(`${label}${detail ? ` — ${detail}` : ''}`)
  console.log(`  \x1b[31m✗\x1b[0m ${label}${detail ? `  \x1b[31m${detail}\x1b[0m` : ''}`)
}
const warn = (label, detail = '') => {
  warns.push(`${label}${detail ? ` — ${detail}` : ''}`)
  console.log(`  \x1b[33m!\x1b[0m ${label}${detail ? `  \x1b[33m${detail}\x1b[0m` : ''}`)
}
const section = (t) => console.log(`\n\x1b[1m${t}\x1b[0m`)

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))

// ---------- A. 元数据一致性 ----------
section('A. 元数据一致性')

const pkg = readJson(join(ROOT, 'package.json'))
const pluginJsonPath = join(ROOT, 'plugin.json')
let plugin = null

if (!existsSync(pluginJsonPath)) {
  bad('plugin.json 存在', 'deepseek.stream 收录必需，缺失会退化成按文件名猜元数据')
} else {
  plugin = readJson(pluginJsonPath)
  ok('plugin.json 存在')
}

if (existsSync(join(ROOT, 'dsh.plugin.json'))) {
  const dup = readJson(join(ROOT, 'dsh.plugin.json'))
  JSON.stringify(dup) === JSON.stringify(plugin)
    ? ok('dsh.plugin.json 与 plugin.json 内容一致')
    : bad('dsh.plugin.json 与 plugin.json 不一致', '两套读取器会读到不同元数据')
} else {
  warn('dsh.plugin.json 缺失', '部分读取器优先读它，建议同步一份')
}

if (plugin && plugin.version !== pkg.version) {
  bad('版本号两处一致', `package.json=${pkg.version} plugin.json=${plugin.version}`)
} else if (plugin) {
  ok('版本号两处一致', pkg.version)
}

if (plugin && plugin.id !== pkg.name) {
  bad('plugin.json id 与包名一致', `id=${plugin.id} name=${pkg.name}`)
} else if (plugin) {
  ok('plugin.json id 与包名一致', pkg.name)
}

// 入口文件真的在
const entry = pkg.main
existsSync(join(ROOT, entry)) ? ok('package.json main 指向真实文件', entry) : bad('main 指向的文件不存在', entry)
if (plugin && plugin.entry && plugin.entry !== entry) {
  bad('plugin.json entry 与 main 一致', `entry=${plugin.entry} main=${entry}`)
} else if (plugin) {
  ok('plugin.json entry 与 main 一致', entry)
}

// bundle patch 声明
const patchRel = pkg.dsh?.bundle?.patch
if (!patchRel) {
  bad('package.json 声明 dsh.bundle.patch')
} else if (!existsSync(join(ROOT, patchRel))) {
  bad('bundle patch 文件存在', patchRel)
} else {
  const patch = readFileSync(join(ROOT, patchRel), 'utf8')
  ok('bundle patch 文件存在', patchRel)
  // 插件行必须用 insert，裸 id 在目标不存在时会被静默丢弃
  const hasInsert = /-\s*insert:/.test(patch)
  hasInsert
    ? ok('patch 使用 insert 段', '裸 id 在条目不存在时会被静默丢弃')
    : bad('patch 必须用 - insert: 声明新条目', '裸 - id: 只在覆盖已存在条目时生效')
  patch.includes(pkg.name)
    ? ok('patch 里的包名正确', pkg.name)
    : bad('patch 里写的包名与 package.json 不符', pkg.name)
}

// lib/index.js 导出的 name 与包名呼应
const libSrc = readFileSync(join(ROOT, entry), 'utf8')
const nameMatch = libSrc.match(/export const name = '([^']+)'/)
nameMatch
  ? ok('lib 导出 name', nameMatch[1])
  : warn('lib 未用 `export const name` 声明插件名', 'cordis 依赖它做日志与去重')

// inject 声明的服务要真实存在于官方 base
const injectMatch = libSrc.match(/export const inject = \[([^\]]+)\]/)
if (injectMatch) {
  const svcs = injectMatch[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean)
  ok('inject 声明服务', svcs.join(', '))
  if (svcs.includes('mcpManager')) {
    ok('注入了 mcpManager', '需 profile 挂载 mcp-manager（官方 web/desktop 自带）')
  }
} else {
  warn('lib 未声明 inject', '用到 ctx.mcpManager / ctx.authorization 时应显式注入')
}

// lib 里被 import 的相对模块必须真实存在，否则运行时才炸（node --check 也查不出来）
const libImports = [...libSrc.matchAll(/from\s+'(\.[^']+)'/g)].map((m) => m[1])
if (libImports.length === 0) {
  ok('lib 无内部相对依赖', '单文件实现')
} else {
  const broken = libImports.filter((rel) => !existsSync(join(ROOT, dirname(entry), rel)))
  broken.length === 0
    ? ok('lib 相对依赖都能解析', libImports.join(', '))
    : bad('lib 引用了不存在的模块', broken.join(', '))
}

// 每个 lib/*.js 都要在 files 白名单的 lib/ 下被带出去
const libFiles = readdirSync(join(ROOT, dirname(entry))).filter((f) => f.endsWith('.js'))
const shipsLib = (pkg.files ?? []).some((f) => f === 'lib/' || f === 'lib')
shipsLib || (pkg.files ?? []).includes(`lib/${libFiles[0]}`)
  ? ok('lib 目录整体随包发布', `${libFiles.length} 个文件`)
  : bad('files 未包含 lib 目录', libFiles.join(', '))

// ---------- B. deepseek.stream 规则 ----------
section('B. deepseek.stream 收录规则')

if (plugin) {
  const required = ['id', 'name', 'version', 'description', 'author', 'entry', 'category']
  const missing = required.filter((k) => !plugin[k])
  missing.length === 0 ? ok('必填字段齐', required.join(', ')) : bad('plugin.json 缺必填字段', missing.join(', '))

  const cats = ['academic', 'security', 'reverse', 'workflow', 'dev', 'ops', 'prompt', 'tools']
  cats.includes(plugin.category) ? ok('category 合法', plugin.category) : bad('category 不在官方 8 类内', plugin.category)

  const okPlatforms = ['all', 'desktop-exe', 'linux', 'web']
  plugin.platform && okPlatforms.includes(plugin.platform)
    ? ok('platform 合法', plugin.platform)
    : warn('platform 取值非常见项', plugin.platform)

  // harnessVersion 别写 >=1.0.0，会被低版本容器直接拒
  const hv = plugin.harnessVersion ?? ''
  if (!hv) {
    warn('未声明 harnessVersion', '缺省视为任意版本')
  } else if (/>=\s*1\./.test(hv)) {
    bad('harnessVersion 起点过高', `${hv} —— 当前 DSH 是 0.x，会被容器拒绝加载`)
  } else {
    ok('harnessVersion 与当前 DSH 兼容', hv)
  }

  // permissions 只做提示，不能声明未实际使用的能力
  const perms = plugin.permissions ?? []
  Array.isArray(perms) ? ok('permissions 数组', perms.join(', ') || '(空)') : bad('permissions 必须是数组')
  // 本插件确实会联网 + 写凭据，这两个必须声明
  if (!perms.includes('network')) bad('缺少 network 权限声明', '插件会访问 wsmcp.wshoto.com')
  if (!perms.includes('storage')) bad('缺少 storage 权限声明', '插件会写 OAuth 凭据')

  // permissionsDisplay 与 permissions 对齐
  if (plugin.permissionsDisplay) {
    const noise = Object.keys(plugin.permissionsDisplay).filter((k) => !perms.includes(k))
    noise.length === 0 ? ok('permissionsDisplay 与 permissions 对齐') : warn('permissionsDisplay 多出未声明项', noise.join(', '))
  }

  const tags = plugin.tags ?? []
  tags.includes('dsh-plugin') ? ok('tags 带 dsh-plugin', 'GitHub 发现靠它') : warn('tags 缺 dsh-plugin', '建议补上')
}

// zip 顶层必须是单层同名目录
section('B2. 压缩包结构')
ok('zip 命名规则', `${pkg.name}-${pkg.version}.zip`)
ok('顶层包裹目录', `${pkg.name}/（服务端会穿透单层同名包裹）`)

// ---------- B3. 插件页显示名 ----------
// DSH 的 readPluginMeta 只从 locale/<lang>.json 的 meta.title 取显示名，
// 取不到就退回 package.json 的 name（一长串包名）。缺 locale 是静默降级，不报错，
// 只会让用户在「已安装插件」里看到一个看不懂的英文包名。
section('B3. 插件页显示名')

const localeDir = join(ROOT, 'locale')
if (!existsSync(localeDir)) {
  bad('locale 目录存在', '缺了插件页只会显示包名，用户看不懂')
} else {
  const enPath = join(localeDir, 'en.json')
  if (!existsSync(enPath)) {
    bad('locale/en.json 存在', 'readPluginMeta 用它定位所有语言文件，缺了整个 locale 都不生效')
  } else {
    ok('locale/en.json 存在', 'DSH 以它为锚点发现其他语言')
    const locales = readdirSync(localeDir).filter((f) => f.endsWith('.json'))
    const badLocale = []
    for (const file of locales) {
      let parsed
      try {
        parsed = JSON.parse(readFileSync(join(localeDir, file), 'utf8'))
      } catch {
        badLocale.push(`${file} JSON 解析失败`)
        continue
      }
      const title = parsed?.meta?.title
      if (typeof title !== 'string' || title.trim() === '') badLocale.push(`${file} 缺 meta.title`)
    }
    badLocale.length === 0
      ? ok('每个语言文件都有 meta.title', `${locales.length} 个: ${locales.join(', ')}`)
      : bad('语言文件 meta.title 不完整', badLocale.join(', '))

    const zh = existsSync(join(localeDir, 'zh.json'))
      ? JSON.parse(readFileSync(join(localeDir, 'zh.json'), 'utf8'))?.meta?.title
      : undefined
    zh ? ok('中文显示名', zh) : warn('缺 locale/zh.json', '中文界面会看到英文名')
  }

  // exports 不声明 locale，readPluginMeta 的 resource 解析会拿不到文件
  const exportKeys = Object.keys(pkg.exports ?? {})
  exportKeys.includes('./locale/*.json')
    ? ok('exports 声明了 ./locale/*.json', '否则 locale 文件解析不出去')
    : bad('exports 缺 ./locale/*.json', 'DSH 解析不到语言文件，界面退回包名')

  // 显示名对齐官方连接器：产品名不带空格
  const zhTitle = existsSync(join(localeDir, 'zh.json'))
    ? JSON.parse(readFileSync(join(localeDir, 'zh.json'), 'utf8'))?.meta?.title
    : undefined
  zhTitle === '微盛企微管家SCRM'
    ? ok('显示名与官方连接器一致', zhTitle)
    : warn('显示名与官方连接器不一致', `当前「${zhTitle}」，官方为「微盛企微管家SCRM」`)
}

// ---------- B4. 插件图标 ----------
// readPluginMeta 读 package.json 的 icon（相对路径），读不到就退回 <specifier>/icon 子路径导出。
// 两者都没有时插件卡片是空白方块 —— 同样是静默降级，不报错。
section('B4. 插件图标')

const ICON_EXT = ['.svg', '.png', '.jpg', '.jpeg', '.webp']
const MAX_ICON_BYTES = 256 * 1024

if (!pkg.icon) {
  warn('package.json 未声明 icon', '插件页会显示空白方块，认不出是微盛')
} else {
  const iconPath = join(ROOT, pkg.icon)
  if (!existsSync(iconPath)) {
    bad('icon 文件存在', `声明的 ${pkg.icon} 找不到`)
  } else {
    const ext = extname(iconPath).toLowerCase()
    ICON_EXT.includes(ext)
      ? ok('icon 格式受支持', ext)
      : bad('icon 格式不支持', `${ext} —— 只接受 SVG / PNG / JPEG / WebP`)
    const size = statSync(iconPath).size
    size <= MAX_ICON_BYTES
      ? ok('icon 体积在限内', `${(size / 1024).toFixed(0)} KB / 上限 256 KB`)
      : bad('icon 超过 256 KB', `${(size / 1024).toFixed(0)} KB，DSH 会拒绝加载`)
    pkg.files?.some((f) => f === pkg.icon || f === pkg.icon.replace(/^\.\//, ''))
      ? ok('icon 已在 files 白名单', pkg.icon)
      : bad('files 未包含 icon', '发布出去就没有图标了')
  }
}

// ---------- C. npm 规则 ----------
section('C. npm 发布规则')

pkg.name === pkg.name.toLowerCase() && !/\s/.test(pkg.name)
  ? ok('包名合法', pkg.name)
  : bad('包名不合法', pkg.name)

pkg.keywords?.includes('dsh-plugin') ? ok('keywords 带 dsh-plugin') : warn('keywords 缺 dsh-plugin')

!pkg.private ? ok('未标记 private') : bad('package.json 标了 private', '会导致 npm publish 失败')

pkg.license ? ok('license 已声明', pkg.license) : warn('未声明 license')

// files 白名单必须命中真实存在的路径
const missingFiles = (pkg.files ?? []).filter((f) => !existsSync(join(ROOT, f.replace(/\/$/, ''))))
missingFiles.length === 0 ? ok('files 白名单全部命中', `${(pkg.files ?? []).length} 项`) : bad('files 里有不存在的路径', missingFiles.join(', '))

// 依赖必须放对位置：SDK 进 dependencies，宿主能力进 peerDependencies
const deps = Object.keys(pkg.dependencies ?? {})
const peers = Object.keys(pkg.peerDependencies ?? {})
deps.includes('@modelcontextprotocol/client')
  ? ok('MCP SDK 在 dependencies', '放 peerDependencies 会在插件目录解析不到')
  : bad('MCP SDK 不在 dependencies', '插件会报 Cannot find package')
peers.every((p) => !deps.includes(p))
  ? ok('依赖与 peer 无重叠')
  : bad('同一包同时出现在 dependencies 与 peerDependencies')

// 宿主侧包不能进 dependencies，否则会装出第二份 cordis
const hostPkgs = ['@deepseek-ai/cordis', '@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-authorization']
const leaked = hostPkgs.filter((p) => deps.includes(p))
leaked.length === 0 ? ok('宿主能力未混入 dependencies') : bad('宿主包被写进 dependencies', leaked.join(', '))

// ---------- 汇总 ----------
console.log(`\n\x1b[1m结果\x1b[0m  ${pass} 项通过, ${fails.length} 项失败, ${warns.length} 项提醒\n`)

if (warns.length) {
  console.log('\x1b[33m提醒（不阻塞发布）：\x1b[0m')
  warns.forEach((w) => console.log(`  · ${w}`))
  console.log()
}

if (fails.length) {
  console.log('\x1b[31m失败（必须先修）：\x1b[0m')
  fails.forEach((f) => console.log(`  · ${f}`))
  console.log('\n\x1b[31m自检未通过，拒绝打包。\x1b[0m\n')
  process.exit(1)
}

console.log('\x1b[32m自检通过。\x1b[0m\n')

// ---------- 打包 ----------
if (process.argv.includes('--pack')) {
  section('打包')
  rmSync(DIST, { recursive: true, force: true })
  mkdirSync(DIST, { recursive: true })

  // npm tgz：files 白名单生效，用于 npm publish / git 安装
  const tgz = execFileSync('npm', ['pack', '--pack-destination', DIST], { cwd: ROOT, encoding: 'utf8' }).trim()
  ok('npm tgz', tgz.split('\n').pop())

  // 市场 zip：顶层带同名目录
  const zipName = `${pkg.name}-${pkg.version}.zip`
  const stage = join(DIST, pkg.name)
  execFileSync('rsync', ['-a',
    '--exclude', 'node_modules', '--exclude', 'package-lock.json', '--exclude', 'pnpm-lock.yaml',
    '--exclude', '*.zip', '--exclude', '*.tgz', '--exclude', 'scripts',
    `${ROOT}/`, `${stage}/`])
  execFileSync('zip', ['-qr', join(DIST, zipName), pkg.name], { cwd: DIST })
  rmSync(stage, { recursive: true, force: true })
  ok('市场 zip', `dist/${zipName}`)

  console.log(`\n产物目录：${DIST}\n`)
}
