/**
 * Bundled `ida-assist` skill provider.
 *
 * Registers a `skills` provider whose one candidate points at the
 * `skills/ida-assist/` directory shipped inside this package. The registry
 * lists it in the main agent's skill catalog, and the body is read only when
 * the skill is loaded.
 *
 * The rank is the inlined `BUNDLED_SKILL_RANK` (600, matching
 * `@deepseek-ai/dsh-skill`): above user-level copies (400/500), below a
 * project-level `.dsh/skills` copy (100) — so a same-named skill in
 * `~/.agents/skills/` still wins while it exists, and the bundled body takes
 * over once that copy is removed.
 *
 * @module @bookqaq/dsh-ida-analyst-preset/skill-provider
 */
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Skill name shared with the filesystem copies. */
const SKILL_NAME = 'ida-assist'
/** Provider id reported on every candidate and definition. */
const PROVIDER_NAME = 'dsh-ida-analyst'
/**
 * `BUNDLED_SKILL_RANK` (600 in `@deepseek-ai/dsh-skill`), inlined so this
 * bundle imports no dsh package at runtime.
 */
const BUNDLED_SKILL_RANK = 600

const SKILL_DIR_URL = new URL('../skills/ida-assist/', import.meta.url)
const SKILL_FILE_URL = new URL('SKILL.md', SKILL_DIR_URL)
const RESOURCE_BASE = {
  kind: 'directory',
  path: fileURLToPath(SKILL_DIR_URL),
}
const INVOCATION = {
  modelInvocable: true,
  userInvocable: true,
}

/** Strip one layer of matching single/double quotes from a YAML scalar. */
function unquote(value) {
  const trimmed = value.trim()
  const first = trimmed[0]
  if (trimmed.length >= 2 && (first === "'" || first === '"') && trimmed.at(-1) === first) {
    return first === "'" ? trimmed.slice(1, -1).replaceAll("''", "'") : trimmed.slice(1, -1)
  }
  return trimmed
}

/**
 * Parse the SKILL.md frontmatter and body.
 *
 * Only the single-line `key: 'value'` scalars this skill uses are handled;
 * a folded continuation line is appended to the previous scalar. Throws on a
 * missing name/description so a broken file fails provider registration
 * visibly.
 *
 * @param {string} raw - the SKILL.md text.
 * @returns {{ name: string, description: string, whenToUse?: string, content: string }} the parsed skill.
 */
export function parseSkill(raw) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) throw new Error(`${SKILL_NAME}: SKILL.md has no YAML frontmatter`)
  const fields = {}
  let key
  for (const line of frontmatter[1].split(/\r?\n/)) {
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/u.exec(line)
    if (match !== null) {
      key = match[1]
      fields[key] = match[2]
      continue
    }
    if (key !== undefined && /^\s+\S/u.test(line)) fields[key] += ` ${line.trim()}`
  }
  const skillName = unquote(fields.name ?? '')
  const description = unquote(fields.description ?? '')
  if (skillName.length === 0 || description.length === 0) {
    throw new Error(`${SKILL_NAME}: SKILL.md frontmatter requires name and description`)
  }
  const whenToUse = fields.whenToUse === undefined ? undefined : unquote(fields.whenToUse)
  return {
    name: skillName,
    description,
    ...(whenToUse === undefined ? {} : { whenToUse }),
    content: raw.slice(frontmatter[0].length).trim(),
  }
}

/** Read once at activation. */
const loaded = parseSkill(readFileSync(SKILL_FILE_URL, 'utf8'))

const provider = {
  name: PROVIDER_NAME,
  list: () =>
    Promise.resolve([
      {
        name: SKILL_NAME,
        description: loaded.description,
        ...(loaded.whenToUse === undefined ? {} : { whenToUse: loaded.whenToUse }),
        invocation: INVOCATION,
        provider: PROVIDER_NAME,
        source: 'bundled',
        rank: BUNDLED_SKILL_RANK,
        resourceBase: RESOURCE_BASE,
        locator: fileURLToPath(SKILL_FILE_URL),
      },
    ]),
  async get() {
    // Re-read the file on load; metadata still comes from `list()`.
    const parsed = parseSkill(await readFile(SKILL_FILE_URL, 'utf8'))
    return {
      name: SKILL_NAME,
      description: parsed.description,
      ...(parsed.whenToUse === undefined ? {} : { whenToUse: parsed.whenToUse }),
      invocation: INVOCATION,
      provider: PROVIDER_NAME,
      source: 'bundled',
      resourceBase: RESOURCE_BASE,
      content: parsed.content,
    }
  },
}

/**
 * Register the bundled skill provider on `ctx.skills`.
 *
 * The bundle root row calls this directly, so the skill is registered as soon
 * as the service exists and the row itself has no hard dependency on it.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @returns {unknown} the injection fiber, which owns the registration.
 */
export function registerSkillProvider(ctx) {
  return ctx.inject(['skills'], (child) => {
    child.skills.registerProvider(() => provider)
  })
}

/** Plugin name for loader diagnostics. */
export const name = 'ida-assist-skill'
/** Service required when this module is mounted as a loader row of its own. */
export const inject = ['skills']

/** Register the bundled skill provider on `ctx.skills`. */
export function apply(ctx) {
  ctx.skills.registerProvider(() => provider)
}
