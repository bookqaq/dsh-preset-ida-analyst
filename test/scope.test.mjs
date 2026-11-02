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

import {
  apply,
  buildPolicy,
  denialReason,
  foreignToolNames,
  formatHexDump,
  isAllowedTool,
  name,
  parseReadBinaryArgs,
  READ_BINARY_DEFAULT_LENGTH,
  READ_BINARY_MAX_LENGTH,
  registerReadBinaryTool,
} from '../scope.mjs'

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
  const calls = { restrict: [], guard: [], register: [] }
  return {
    calls,
    ctx: {
      logger: { info() {}, warn() {} },
      tools: {
        schemas: () => schemas,
        restrict: (filter) => { calls.restrict.push(filter) },
        guard: (guard) => { calls.guard.push(guard) },
        register: (definition) => { calls.register.push(definition) },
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
    'read_binary',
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
      register() {},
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
  assert.equal(quiet.calls.restrict.length, 0)
  assert.equal(quiet.calls.guard.length, 0)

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

// ── read_binary ──────────────────────────────────────────────────────────────

test('apply() registers the read_binary tool exactly once', () => {
  const { ctx, calls } = fakeCtx()
  apply(ctx, {})
  apply(ctx, {})

  const tools = calls.register.map((definition) => definition.name)
  assert.deepEqual(tools, ['read_binary', 'read_binary'])
})

test('registerReadBinaryTool registers a renderable, executable definition', () => {
  const { ctx, calls } = fakeCtx()
  registerReadBinaryTool(ctx)

  const tool = calls.register[0]
  assert.equal(tool.name, 'read_binary')
  assert.equal(tool.parameters.type, 'object')
  assert.deepEqual(tool.parameters.required, ['file_path'])
  assert.equal(typeof tool.output.render, 'function')
  assert.equal(typeof tool.execute, 'function')

  const rendered = tool.output.render({}, {
    path: 'sample.bin', offset: 0, length: 16, size: 32, eof: false, dump: '00  4d 5a',
  })
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /sample\.bin — 32 bytes/)
  assert.match(rendered[0].text, /next offset 16/)
})

test('read_binary execute() resolves, stats and reads a byte window through the fs backend', async () => {
  const target = { displayPath: '/tmp/sample.bin', targetKey: '/tmp/sample.bin' }
  const fs = {
    resolve: async (path, options) => {
      assert.equal(path, '/tmp/sample.bin')
      assert.equal(options.cwd, '/ws')
      return target
    },
    stat: async () => ({ type: 'file', size: 8 }),
    readByteRange: async (t, range) => {
      assert.equal(t, target)
      assert.deepEqual(range, { offset: 2, length: 3 })
      return new Uint8Array([0x41, 0x00, 0x7e])
    },
  }
  const { ctx, calls } = fakeCtx()
  const workingDirectory = { ensure: async (agent, signal) => {
    assert.equal(agent.id, 'session-1')
    return '/ws'
  } }
  registerReadBinaryTool({ ...ctx, fs, workingDirectory })
  const tool = calls.register[0]

  const value = await tool.execute(
    { file_path: '/tmp/sample.bin', offset: 2, length: 3 },
    { agent: { id: 'session-1' }, signal: undefined },
  )
  assert.deepEqual(value, {
    path: '/tmp/sample.bin',
    offset: 2,
    length: 3,
    size: 8,
    eof: false,
    dump: '00000002  41 00 7e                                          |A.~|',
  })
})

test('read_binary execute() refuses missing and non-regular files', async () => {
  const target = { displayPath: '/tmp/gone.bin' }
  const exec = {}
  const cases = [
    { stat: async () => undefined, message: /not found/ },
    { stat: async () => ({ type: 'directory' }), message: /not a regular file/ },
  ]
  for (const { stat, message } of cases) {
    const { ctx, calls } = fakeCtx()
    registerReadBinaryTool({
      ...ctx,
      fs: { resolve: async () => target, stat, readByteRange: async () => new Uint8Array() },
    })
    await assert.rejects(() => calls.register[0].execute({ file_path: '/tmp/gone.bin' }, exec), message)
  }
})

test('parseReadBinaryArgs defaults, bounds and rejects', () => {
  assert.deepEqual(parseReadBinaryArgs({ file_path: 'a.bin' }), {
    filePath: 'a.bin',
    offset: 0,
    length: READ_BINARY_DEFAULT_LENGTH,
  })
  assert.deepEqual(
    parseReadBinaryArgs({ file_path: 'a.bin', offset: 16, length: 256 }),
    { filePath: 'a.bin', offset: 16, length: 256 },
  )
  assert.equal(READ_BINARY_DEFAULT_LENGTH, 4096)
  assert.equal(READ_BINARY_MAX_LENGTH, 65536)
  for (const bad of [
    {},
    { file_path: '  ' },
    { file_path: 'a.bin', offset: -1 },
    { file_path: 'a.bin', offset: 1.5 },
    { file_path: 'a.bin', length: 0 },
    { file_path: 'a.bin', length: READ_BINARY_MAX_LENGTH + 1 },
  ]) {
    assert.throws(() => parseReadBinaryArgs(bad), Error)
  }
})

test('formatHexDump renders 16-byte rows with ASCII column and base offsets', () => {
  const bytes = new Uint8Array([
    0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00,
    0x04, 0x00, 0x00, 0x00, 0xff, 0xff, 0x00, 0x00,
    0x41, 0x7e,
  ])
  const lines = formatHexDump(bytes, 0x10).split('\n')
  assert.equal(lines.length, 2)
  assert.equal(
    lines[0],
    '00000010  4d 5a 90 00 03 00 00 00  04 00 00 00 ff ff 00 00  |MZ..............|',
  )
  assert.equal(
    lines[1],
    '00000020  41 7e                                             |A~|',
  )
  assert.equal(formatHexDump(new Uint8Array(), 0), '')
})
