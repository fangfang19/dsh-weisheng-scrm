/**
 * AI 员工的配置存储。
 *
 * 员工不是运行期动态注册的 Agent 预设（那条路要改平台的组合树，没验证过），
 * 而是一份配置：插件只注册一个通用预设，每个员工靠这份配置拼出角色。
 * 点开员工 = 用固定预设开会话，把配置拼成开场指令注入进去。
 *
 * 存在 ~/.dsh/weisheng-scrm/employees.json，纯 JSON，用户能备份能改。
 * 文件不存在时写入三份内置模板（只种一次，之后可编辑可删）。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

/** 文件位置：跟 DSH 的其他状态放一起，卸载插件也不至于丢得太莫名 */
const FILE = join(homedir(), '.dsh', 'weisheng-scrm', 'employees.json')

/** 能力勾选的取值，界面上的中文名在 client.js，这里只认同这些 id */
export const MODULES = ['customer', 'group', 'tag', 'livecode', 'massend', 'chance', 'chat']

/** 名字、职责、说明的长度上限，防止一条配置撑爆提示词 */
const LIMITS = { name: 24, role: 60, instructions: 2000 }

/** 内置模板：新装的用户打开面板就能看到一个能用的员工，不用先学会建 */
const TEMPLATES = [
  {
    id: 'builtin-customer-success',
    name: '小盛·客户成功',
    emoji: '🌱',
    role: '负责我名下客户的日常跟进提醒和话术建议',
    instructions:
      '每天早上帮我看一遍我名下的客户，列出今天该跟进的、超过 7 天没联系的、刚进群还没打招呼的。'
      + '每条给一句具体的话术建议，不要空泛。发现客户有明确意向时，提醒我去建商机。',
    modules: ['customer', 'tag', 'chat'],
  },
  {
    id: 'builtin-sales-assistant',
    name: '小盛·销售助理',
    emoji: '📈',
    role: '盯商机流转，梳理卡单原因',
    instructions:
      '帮我梳理商机：哪些超过 14 天没推进、哪些卡在同一个阶段太久、哪些金额大但联系人只有一个。'
      + '每个商机给一句下一步动作建议，说清找谁、说什么。',
    modules: ['customer', 'chance'],
  },
  {
    id: 'builtin-private-ops',
    name: '小盛·私域运营',
    emoji: '🎯',
    role: '管群、管活码、管群发节奏',
    instructions:
      '帮我盯私域盘子：哪些群最近没人说话、哪些活码快过期或加人异常、上一次群发是什么时候、'
      + '群发之后的进群和回复情况怎么样。给下周的运营动作建议，最多三条，要能直接执行。',
    modules: ['group', 'livecode', 'massend'],
  },
]

let writing = Promise.resolve()

function seedRecord(template) {
  const now = new Date().toISOString()
  return { ...template, createdAt: now, updatedAt: now, builtin: true }
}

function normalizeInput(input, previous) {
  const source = input !== null && typeof input === 'object' ? input : {}
  const pick = (key, limit) => {
    const value = source[key]
    if (typeof value !== 'string') return previous ? previous[key] : ''
    return value.trim().slice(0, limit)
  }
  const modules = Array.isArray(source.modules)
    ? source.modules.filter((item) => MODULES.includes(item))
    : previous
      ? previous.modules
      : []
  return {
    name: pick('name', LIMITS.name) || '未命名员工',
    emoji: pick('emoji', 8) || '🤖',
    role: pick('role', LIMITS.role),
    instructions: pick('instructions', LIMITS.instructions),
    modules,
  }
}

async function readFileState() {
  try {
    const raw = await readFile(FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed?.items)) return { existed: true, items: parsed.items }
    return { existed: true, items: [] }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    return { existed: false, items: [] }
  }
}

/** 串行化写入，避免两个请求同时改名导致文件半截 */
function enqueue(task) {
  const next = writing.then(task, task)
  writing = next.then(() => undefined, () => undefined)
  return next
}

async function persist(items) {
  await mkdir(dirname(FILE), { recursive: true })
  const temp = `${FILE}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temp, JSON.stringify({ version: 1, items }, null, 2), 'utf8')
  await rename(temp, FILE)
}

export function createEmployeeStore() {
  /**
   * 读当前状态。文件不存在时返回内存里的模板（不在这里落盘）：
   * 写操作都在 enqueue 里，读操作再排队会互相等死。
   */
  async function snapshot() {
    const state = await readFileState()
    return state.existed ? state.items : TEMPLATES.map(seedRecord)
  }

  return {
    async list() {
      const state = await readFileState()
      if (state.existed) return state.items
      /* 首次打开面板：把模板落盘，之后它就是唯一事实来源 */
      const seeded = TEMPLATES.map(seedRecord)
      return enqueue(async () => {
        await persist(seeded)
        return seeded
      })
    },

    async create(input) {
      return enqueue(async () => {
        const items = await snapshot()
        const now = new Date().toISOString()
        const record = {
          id: `emp-${randomBytes(6).toString('hex')}`,
          ...normalizeInput(input, null),
          createdAt: now,
          updatedAt: now,
        }
        const next = [...items, record]
        await persist(next)
        return record
      })
    },

    async update(id, input) {
      return enqueue(async () => {
        const items = await snapshot()
        const index = items.findIndex((item) => item.id === id)
        if (index === -1) throw new Error('员工不存在')
        const record = {
          ...items[index],
          ...normalizeInput(input, items[index]),
          id,
          updatedAt: new Date().toISOString(),
        }
        const next = [...items]
        next[index] = record
        await persist(next)
        return record
      })
    },

    async remove(id) {
      return enqueue(async () => {
        const items = await snapshot()
        const next = items.filter((item) => item.id !== id)
        if (next.length === items.length) throw new Error('员工不存在')
        await persist(next)
        return { removed: id }
      })
    },
  }
}