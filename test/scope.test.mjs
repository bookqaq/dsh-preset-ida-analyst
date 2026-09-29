/**
 * Unit tests for the preset's enforced tool surface.
 *
 * The registry is faked: these tests pin the POLICY (what is allowed, what the
 * deny list contains, what a refused call says), not the registry internals. A
 * real mount check happens through `plugin_manager` and a session on the preset.
 *
 * Run: node --test dsh-preset-ida-analyst/test/
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { apply, buildPolicy, denialReason, foreignToolNames, isAllowedTool, name } from '../scope.mjs'

const IDA = 'mcp__ida-pro__'
const FOREIGN_GLOBAL_SCHEMAS = [
  { name: 'web_search' },
  { name: 'ssh_exec' },
  { name: 'free_search_test' },
  { name: 'mcp__playwright__browser_navigate' },
  { name: 'mcp_probe' },
  { name: 'run_code' },
]

/** Minimal registry double recording every call the plugin makes. */
function fakeCtx(schemas = FOREIGN_GLOBAL_SCHEMAS) {
  const calls = { restrict: [], guard: [] }
  return {
    calls,
    ctx: {
      logger: { info() {}, warn() {} },
      tools: {
        schemas: () => schemas,
        restrict: (filter) => { calls.restrict.push(filter) },
        guard: (guard) => { calls.guard.push(guard) },
      },
    },
  }
}

test('default policy keeps the IDA namespace and the report tools', () => {
  const policy = buildPolicy()

  assert.equal(policy.serverName, 'ida-pro')
  assert.equal(policy.enforce, true)
  assert.equal(policy.hideForeignTools, true)

  for (const allowed of [
    `${IDA}decompile`,
    `${IDA}list_funcs`,
    `${IDA}py_eval`,
    'read',
    'write',
    'edit',
    'read_image',
    'todo_write',
    'ask_user_question',
  ]) {
    assert.equal(isAllowedTool(allowed, policy), true, `${allowed} must stay allowed`)
  }
})

test('default policy refuses everything foreign, including near-miss namespaces', () => {
  const policy = buildPolicy()

  for (const refused of [
    'bash',
    'web_search',
    'ssh_exec',
    'skill',
    'mcp__playwright__browser_navigate',
    'mcp__ida_pro__decompile',
    'mcp__ida-pro-b__decompile',
    'mcp__ida__decompile',
    'read_file',
    '',
    undefined,
  ]) {
    assert.equal(isAllowedTool(refused, policy), false, `${String(refused)} must be refused`)
  }
})

test('config widens the surface without widening the IDA namespace', () => {
  const policy = buildPolicy({
    serverName: 'ida-b',
    allowedToolPrefixes: ['mcp__ida-pro__'],
    allowedTools: ['web_search'],
    enforce: false,
    hideForeignTools: false,
  })

  assert.equal(policy.enforce, false)
  assert.equal(policy.hideForeignTools, false)
  assert.equal(isAllowedTool('mcp__ida-b__decompile', policy), true)
  assert.equal(isAllowedTool('mcp__ida-pro__decompile', policy), true)
  assert.equal(isAllowedTool('web_search', policy), true)
  assert.equal(isAllowedTool('ssh_exec', policy), false)
})

test('deny list is the global projection minus the allowed surface', () => {
  const names = foreignToolNames(FOREIGN_GLOBAL_SCHEMAS, buildPolicy())

  assert.deepEqual(names, [
    'web_search',
    'ssh_exec',
    'free_search_test',
    'mcp__playwright__browser_navigate',
    'mcp_probe',
  ])
  // `run_code` is the reserved PTC transport; naming it makes `restrict()` throw.
  assert.equal(names.includes('run_code'), false)
})

test('deny list is empty when every global tool is inside the surface', () => {
  const schemas = [{ name: `${IDA}decompile` }, { name: 'todo_write' }, { name: 'run_code' }]
  assert.deepEqual(foreignToolNames(schemas, buildPolicy()), [])
})

test('apply() hides foreign globals and installs exactly one guard', () => {
  const { ctx, calls } = fakeCtx()
  apply(ctx, {})

  assert.equal(calls.restrict.length, 1)
  assert.deepEqual(calls.restrict[0], {
    deny: ['web_search', 'ssh_exec', 'free_search_test', 'mcp__playwright__browser_navigate', 'mcp_probe'],
  })
  assert.equal(calls.guard.length, 1)

  const guard = calls.guard[0]
  assert.equal(guard({ name: `${IDA}decompile` }), undefined)
  assert.equal(guard({ name: 'todo_write' }), undefined)

  const reason = guard({ name: 'web_search' })
  assert.equal(typeof reason, 'string')
  assert.match(reason, /web_search/)
  assert.match(reason, /mcp__ida-pro__\*/)
})

test('apply() degrades to the guard when the registry refuses the restriction', () => {
  const warnings = []
  const calls = { guard: [] }
  apply({
    logger: { info() {}, warn: (message) => { warnings.push(message) } },
    tools: {
      schemas: () => FOREIGN_GLOBAL_SCHEMAS,
      restrict() { throw new Error('requires a scoped context') },
      guard: (guard) => { calls.guard.push(guard) },
    },
  }, {})

  assert.equal(calls.guard.length, 1)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /could not hide foreign tools/)
  assert.match(warnings[0], /dispatch guard still refuses/)
})

test('apply() honours enforce and hideForeignTools switches', () => {
  const quiet = fakeCtx()
  apply(quiet.ctx, { enforce: false, hideForeignTools: false })
  assert.deepEqual(quiet.calls, { restrict: [], guard: [] })

  const guardOnly = fakeCtx()
  apply(guardOnly.ctx, { hideForeignTools: false })
  assert.deepEqual(guardOnly.calls.restrict, [])
  assert.equal(guardOnly.calls.guard.length, 1)
})

test('config validation rejects malformed lists loudly', () => {
  assert.throws(() => buildPolicy({ allowedTools: 'web_search' }), TypeError)
  assert.throws(() => buildPolicy({ allowedToolPrefixes: [''] }), TypeError)
  assert.throws(() => buildPolicy({ allowedTools: ['ok', 42] }), TypeError)
})

test('denial reason names the tool, the allowed namespace and the escape route', () => {
  const reason = denialReason('ssh_exec', buildPolicy())
  assert.match(reason, /`ssh_exec`/)
  assert.match(reason, /not part of the IDA analyst surface/)
  assert.match(reason, /Tell the user/)
})

test('plugin identity is stable for loader diagnostics', () => {
  assert.equal(name, 'ida-analyst-scope')
})
