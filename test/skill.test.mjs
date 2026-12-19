/**
 * Unit tests for the bundled `ida-assist` skill provider.
 *
 * Pure file-and-logic checks, no Cordis runtime: the shipped SKILL.md must
 * parse into the candidate shape the `skills` registry expects, and its body
 * must teach delegation (`ida_task` → the `ida-analyst` preset), not the
 * user-level script pipeline it replaces. `import '../lib/skill-provider.mjs'`
 * doubles as a smoke test: the module reads and parses SKILL.md at activation,
 * so a broken file fails the import visibly.
 *
 * @module test/skill.test
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseSkill } from '../lib/skill-provider.mjs'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const skillPath = `${repoRoot}skills/ida-assist/SKILL.md`
const raw = readFileSync(skillPath, 'utf8')

test('the shipped SKILL.md parses into the registry candidate shape', () => {
  const parsed = parseSkill(raw)

  assert.equal(parsed.name, 'ida-assist')
  assert.equal(typeof parsed.description, 'string')
  assert.ok(parsed.description.length > 0, 'description must be non-empty')
  assert.equal(typeof parsed.whenToUse, 'string')
  assert.ok(parsed.whenToUse.length > 0, 'whenToUse must be non-empty')
  assert.equal(typeof parsed.content, 'string')
  assert.ok(parsed.content.length > 0, 'the body must be non-empty')
  assert.ok(!parsed.content.includes('---'), 'the frontmatter fence must not leak into the body')
})

test('the body routes the main agent to delegation, not to the bridge', () => {
  const parsed = parseSkill(raw)

  // The delegation tool name must match the patch's `toolName: ida_task`.
  assert.ok(parsed.content.includes('ida_task'), 'the body must name the ida_task delegation tool')
  assert.ok(parsed.content.includes('ida-analyst'), 'the body must name the ida-analyst preset')
  assert.ok(
    /not\**\s+in this agent's catalog/i.test(parsed.content),
    'the body must state the tools are absent from the delegating agent',
  )
  assert.ok(/Never call or invent/i.test(parsed.content), 'the body must forbid calling the tools here')
  // The replaced user-level pipeline must be gone.
  assert.ok(!parsed.content.includes('ida_assist.py'), 'the script pipeline is the user-level skill’s job, not this copy')
  // Fallback guidance: the tool is absent when the bundle is not installed.
  assert.ok(/not installed/i.test(parsed.content), 'the body must tell the model what an absent ida_task means')
})

test('parseSkill strips one quote layer from scalars', () => {
  const single = parseSkill('---\nname: \'x-y\'\ndescription: "a \\"quoted\\" thing"\n---\nBody.')
  assert.equal(single.name, 'x-y')
  assert.equal(single.description, 'a \\"quoted\\" thing')
  assert.equal(single.content, 'Body.')
  assert.equal(single.whenToUse, undefined)
})

test('parseSkill appends folded continuation lines to the previous scalar', () => {
  const parsed = parseSkill('---\nname: x-y\ndescription: first\n  second\n---\nBody.')
  assert.equal(parsed.description, 'first second')
})

test('parseSkill throws visibly on a broken file', () => {
  assert.throws(() => parseSkill('no frontmatter at all'), /frontmatter/)
  assert.throws(() => parseSkill('---\nname: x-y\n---\nBody.'), /requires name and description/)
})
