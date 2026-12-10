/**
 * 把随包分发的 SKILL.md 注册成 DSH 运行时技能。
 *
 * 为什么需要它：
 *   SCRM 的 MCP 工具不是「随便调」的——check-identity → fetch-url 读接口目录
 *   → list-apis → fetch-api-doc → call-api，少一步就报错；还有一套对用户说话的
 *   口径要求。这些规则写在 SKILL.md 里，靠 MCP instructions 下发只能覆盖一部分，
 *   注册成技能后 agent 才会主动加载完整规则。
 *
 * 技能内容来自连接器包（V3.0）自带的 SKILL.md，不做二次编辑。
 */
import { readFileSync } from 'node:fs'

const SKILL_NAME = 'wecom-weisheng-scrm-skill'
const SKILL_FILE = new URL('../skills/wecom-weisheng-scrm-skill/SKILL.md', import.meta.url)

/**
 * 拆分 frontmatter 与正文。这里不引 yaml 依赖：本文件的 frontmatter 都是
 * 单行 `key: "value"`，用极简解析足够，且不会因为解析失败整块丢失。
 *
 * @param {string} text
 * @returns {{ meta: Record<string, string>, body: string }}
 */
export function parseSkillFile(text) {
  const normalized = text.replace(/^\uFEFF/, '')
  if (!normalized.startsWith('---')) return { meta: {}, body: normalized.trim() }

  const close = normalized.indexOf('\n---', 3)
  if (close === -1) return { meta: {}, body: normalized.trim() }

  const meta = {}
  for (const line of normalized.slice(3, close).split('\n')) {
    const matched = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.trim())
    if (!matched) continue
    let value = matched[2].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    meta[matched[1]] = value
  }

  const body = normalized.slice(normalized.indexOf('\n', close + 1) + 1).trim()
  return { meta, body }
}

const { meta, body } = parseSkillFile(readFileSync(SKILL_FILE, 'utf8'))

/** 技能定义（name / description 均取自连接器包自带 SKILL.md，不做改写） */
export const skill = {
  name: SKILL_NAME,
  description: meta.description_zh ?? meta.description ?? '',
  content: body,
  metadata: {
    version: meta.version,
    author: meta.author,
  },
  invocation: { modelInvocable: true, userInvocable: true },
}