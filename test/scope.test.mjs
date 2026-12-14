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
import { homedir } from 'node:os'
import { test } from 'node:test'

import {
  apply,
  buildPolicy,
  denialReason,
  findIdaExecutable,
  foreignToolNames,
  formatHexDump,
  isAllowedTool,
  name,
  parseOpenInIdaArgs,
  parseReadBinaryArgs,
  rankIdaAppNames,
  READ_BINARY_DEFAULT_LENGTH,
  READ_BINARY_MAX_LENGTH,
  registerOpenInIdaTool,
  registerReadBinaryTool,
  resolveIdaExecutable,
} from '../scope.mjs'
import {
  DEFAULT_LAUNCH_COMMAND,
  parseLaunchCommand,
  tokenizeCommandLine,
} from '../lib/launch.mjs'

const IDA = 'mcp__ida-assist__'
const HOST_TOOLS = [
  'python',
  'execute_command',
  'read_file',
  'list_dir',
  'find_files',
  'search_files',
  'write_file',
  'edit_file',
  'create_directory',
  'move_path',
  'delete_path',
  'mesh_script_fanout',
]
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

test('default policy keeps the IDA Assist namespace and the report tools', () => {
  const policy = buildPolicy()

  assert.equal(policy.serverName, 'ida-assist')
  assert.equal(policy.enforce, true)
  assert.equal(policy.hideForeignTools, true)
  assert.equal(policy.deniedTools.size, 0)

  for (const allowed of [
    `${IDA}decompile`,
    `${IDA}disassemble`,
    `${IDA}get_xrefs`,
    `${IDA}idb_query`,
    `${IDA}idascript`,
    'read',
    'read_binary',
    'write',
    'edit',
    'read_image',
    'open_in_ida',
    'todo_write',
    'ask_user_question',
  ]) {
    assert.equal(isAllowedTool(allowed, policy), true, `${allowed} must stay allowed`)
  }
})

test('default policy allows the host-side Assist tools — IDA permission cards are the boundary', () => {
  const policy = buildPolicy()

  for (const tool of HOST_TOOLS) {
    assert.equal(isAllowedTool(`${IDA}${tool}`, policy), true, `${IDA}${tool} must be allowed by default`)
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
    'mcp__ida-pro__decompile',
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

test('deniedTools refuses bare names inside the namespace without touching the rest', () => {
  const policy = buildPolicy({ deniedTools: HOST_TOOLS })

  assert.equal(policy.deniedTools.size, HOST_TOOLS.length)
  for (const tool of HOST_TOOLS) {
    assert.equal(isAllowedTool(`${IDA}${tool}`, policy), false, `${IDA}${tool} must be refused`)
  }
  assert.equal(isAllowedTool(`${IDA}decompile`, policy), true)
  assert.equal(isAllowedTool('read', policy), true)
})

test('an exact allowedTools name overrides deniedTools', () => {
  const policy = buildPolicy({ deniedTools: ['python'], allowedTools: [`${IDA}python`] })

  assert.equal(isAllowedTool(`${IDA}python`, policy), true)
  assert.equal(isAllowedTool(`${IDA}execute_command`, policy), true)
})

test('config widens the surface without widening the IDA namespace', () => {
  const policy = buildPolicy({
    serverName: 'ida-b',
    allowedToolPrefixes: ['mcp__ida-assist__'],
    allowedTools: ['web_search'],
    enforce: false,
    hideForeignTools: false,
  })

  assert.equal(policy.enforce, false)
  assert.equal(policy.hideForeignTools, false)
  assert.equal(isAllowedTool('mcp__ida-b__decompile', policy), true)
  assert.equal(isAllowedTool('mcp__ida-assist__decompile', policy), true)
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

test('host tools are hidden only when deniedTools names them', () => {
  const schemas = [...FOREIGN_GLOBAL_SCHEMAS, { name: `${IDA}execute_command` }]

  assert.deepEqual(foreignToolNames(schemas, buildPolicy()), [
    'web_search',
    'ssh_exec',
    'free_search_test',
    'mcp__playwright__browser_navigate',
    'mcp_probe',
  ])

  const strict = buildPolicy({ deniedTools: HOST_TOOLS })
  assert.deepEqual(foreignToolNames(schemas, strict), [
    'web_search',
    'ssh_exec',
    'free_search_test',
    'mcp__playwright__browser_navigate',
    'mcp_probe',
    `${IDA}execute_command`,
  ])
})

test('deny list is empty when every global tool is inside the surface', () => {
  const schemas = [
    { name: `${IDA}decompile` },
    { name: `${IDA}python` },
    { name: 'todo_write' },
    { name: 'run_code' },
  ]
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
  assert.match(reason, /mcp__ida-assist__\*/)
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
  assert.throws(() => buildPolicy({ deniedTools: 'python' }), TypeError)
  assert.throws(() => buildPolicy({ deniedTools: [''] }), TypeError)
  assert.throws(() => buildPolicy({ deniedTools: ['ok', 42] }), TypeError)
})

test('denial reason names the tool, the allowed namespace and the escape route', () => {
  const reason = denialReason('ssh_exec', buildPolicy())
  assert.match(reason, /`ssh_exec`/)
  assert.match(reason, /not part of the IDA analyst surface/)
  assert.match(reason, /Tell the user/)
  assert.doesNotMatch(reason, /deniedTools/)
})

test('denial reason points at deniedTools when that is what refused the call', () => {
  const reason = denialReason(`${IDA}python`, buildPolicy({ deniedTools: ['python'] }))
  assert.match(reason, /`mcp__ida-assist__python`/)
  assert.match(reason, /deniedTools/)
  assert.match(reason, /`python`/)
})

test('plugin identity is stable for loader diagnostics', () => {
  assert.equal(name, 'ida-analyst-scope')
})

// ── read_binary ──────────────────────────────────────────────────────────────

test('apply() registers the read_binary and open_in_ida tools exactly once each', () => {
  const { ctx, calls } = fakeCtx()
  apply(ctx, {})
  apply(ctx, {})

  const tools = calls.register.map((definition) => definition.name)
  assert.deepEqual(tools, ['read_binary', 'open_in_ida', 'read_binary', 'open_in_ida'])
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
  registerReadBinaryTool({
    ...ctx,
    fs,
    get: (serviceName) => (serviceName === 'workingDirectory' ? workingDirectory : undefined),
  })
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

test('read_binary falls back to backend-default paths when the runtime has no workingDirectory', async () => {
  const target = { displayPath: '/tmp/sample.bin' }
  const seen = []
  const { ctx, calls } = fakeCtx()
  registerReadBinaryTool({
    ...ctx,
    fs: {
      resolve: async (path, options) => {
        seen.push(options)
        return target
      },
      stat: async () => ({ type: 'file', size: 1 }),
      readByteRange: async () => new Uint8Array([0x90]),
    },
  })

  await calls.register[0].execute({ file_path: '/tmp/sample.bin' }, { agent: { id: 'session-1' } })
  assert.deepEqual(seen[0].cwd, undefined)

  const missingService = fakeCtx()
  registerReadBinaryTool({
    ...missingService.ctx,
    get: () => undefined,
    fs: {
      resolve: async (path, options) => {
        seen.push(options)
        return target
      },
      stat: async () => ({ type: 'file', size: 1 }),
      readByteRange: async () => new Uint8Array([0x90]),
    },
  })
  await missingService.calls.register[0].execute({ file_path: '/tmp/sample.bin' }, { agent: { id: 'session-1' } })
  assert.deepEqual(seen[1].cwd, undefined)
})

test('read_binary degrades to the DSH 0.3.0 get(session) read when ensure is absent', async () => {
  const target = { displayPath: '/tmp/sample.bin' }
  const fs = {
    resolve: async (path, options) => {
      assert.equal(options.cwd, '/ws-get')
      return target
    },
    stat: async () => ({ type: 'file', size: 1 }),
    readByteRange: async () => new Uint8Array([0x90]),
  }
  const { ctx, calls } = fakeCtx()
  // DSH 0.3.0 splits the service surface: `ensure(agent, signal)` validates and
  // recovers, `get(session)` is the raw read. A service that only carries `get`
  // must still resolve paths instead of silently falling to the backend default.
  const workingDirectory = { get: (session) => {
    assert.equal(session, 'session-9')
    return '/ws-get'
  } }
  registerReadBinaryTool({
    ...ctx,
    fs,
    get: (serviceName) => (serviceName === 'workingDirectory' ? workingDirectory : undefined),
  })
  await calls.register[0].execute({ file_path: '/tmp/sample.bin' }, { agent: { id: 'session-9', session: 'session-9' } })
})

test('the preset tools never read a service property that is not injected', async () => {
  // Cordis resolves `ctx.<service>` through the fiber ancestor chain: a service
  // provided by a SIBLING row (the profile's `working-directory` row) is
  // unreachable that way and the proxy THROWS instead of reading `undefined`.
  // A property read here would therefore fail the whole tool call, which is the
  // regression this test pins: the services are read through `ctx.get()`.
  const target = { displayPath: '/tmp/sample.bin' }
  const fs = {
    resolve: async (path, options) => {
      assert.equal(options.cwd, '/ws')
      return target
    },
    stat: async () => ({ type: 'file', size: 1 }),
    readByteRange: async () => new Uint8Array([0x90]),
  }
  const workingDirectory = { ensure: async () => '/ws' }
  const loader = { idaCommand: () => '/usr/bin/true' }
  const cordisLike = (ctx) => new Proxy({ ...ctx, fs, get: (serviceName) => {
    if (serviceName === 'workingDirectory') return workingDirectory
    if (serviceName === 'idaAnalystLoader') return loader
    return undefined
  } }, {
    get(inner, property, receiver) {
      if (property === 'workingDirectory' || property === 'idaAnalystLoader') {
        throw new Error(`cannot get property "${String(property)}" without inject`)
      }
      return Reflect.get(inner, property, receiver)
    },
  })

  const reader = fakeCtx()
  registerReadBinaryTool(cordisLike(reader.ctx))
  const read = await reader.calls.register[0].execute(
    { file_path: '/tmp/sample.bin' },
    { agent: { id: 'session-1' } },
  )
  assert.equal(read.path, '/tmp/sample.bin')

  const launcher = fakeCtx()
  registerOpenInIdaTool(
    cordisLike(launcher.ctx),
    { idaCommand: '/nonexistent/ida' },
    fakeIdaDeps({ files: ['/usr/bin/true'] }),
  )
  const opened = await launcher.calls.register[0].execute(
    { file_path: '/tmp/sample.bin' },
    { agent: { id: 'session-1' } },
  )
  assert.equal(opened.idaCommand, '/usr/bin/true')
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

// ── launch command parsing ──────────────────────────────────────────────────

test('tokenizeCommandLine splits, quotes and escapes like the Host parser', () => {
  assert.deepEqual(tokenizeCommandLine('assist --mcp'), ['assist', '--mcp'])
  assert.deepEqual(tokenizeCommandLine('  a\tb\n'), ['a', 'b'])
  assert.deepEqual(tokenizeCommandLine('"a b" c'), ['a b', 'c'])
  assert.deepEqual(tokenizeCommandLine("'x y'"), ['x y'])
  assert.deepEqual(tokenizeCommandLine('a\\ b'), ['a b'])
  assert.deepEqual(tokenizeCommandLine('"a\\"b"'), ['a"b'])
  assert.deepEqual(tokenizeCommandLine(''), [])
  assert.throws(() => tokenizeCommandLine('"open'), /unterminated/)
  assert.throws(() => tokenizeCommandLine("'open"), /unterminated/)
})

test('parseLaunchCommand expands a leading tilde and keeps the arguments', () => {
  assert.deepEqual(parseLaunchCommand(`${homedir()}/.idapro/plugins/assist/bin/assist --mcp`), {
    command: `${homedir()}/.idapro/plugins/assist/bin/assist`,
    args: ['--mcp'],
  })
  assert.deepEqual(parseLaunchCommand('~ --connect 127.0.0.1:3000'), {
    command: homedir(),
    args: ['--connect', '127.0.0.1:3000'],
  })
  assert.deepEqual(parseLaunchCommand('~/x/assist.bin'), { command: `${homedir()}/x/assist.bin`, args: [] })
  assert.throws(() => parseLaunchCommand('   '), /empty/)
  assert.throws(() => parseLaunchCommand(null), /empty/)
})

test('the default launch command points at the IDA Assist bridge', () => {
  assert.match(DEFAULT_LAUNCH_COMMAND, /^\/.+\/\.idapro\/plugins\/assist\/bin\/assist --mcp$/)
  assert.equal(DEFAULT_LAUNCH_COMMAND.startsWith(homedir()), true)
})

// ── IDA executable discovery ────────────────────────────────────────────────

test('rankIdaAppNames orders the newest professional build first and skips Free', () => {
  assert.deepEqual(
    rankIdaAppNames([
      'IDA Free 9.5.app',
      'IDA 9.0.app',
      'IDA Professional 9.4.app',
      'IDA Professional 9.5.app',
      'SomeApp.app',
      'IDA Pro 9.5.app',
      'IDA Demo 9.5.app',
    ]),
    ['IDA Professional 9.5.app', 'IDA Pro 9.5.app', 'IDA Professional 9.4.app', 'IDA 9.0.app'],
  )
})

function fakeIdaDeps({ platform = 'darwin', dirs = {}, files = [], homeDir = '/home/u' } = {}) {
  return {
    homeDir,
    platform,
    readdir: (dir) => dirs[dir] ?? null,
    isFile: (path) => files.includes(path),
  }
}

test('findIdaExecutable prefers /Applications, then ~/Applications, newest first', () => {
  const deps = fakeIdaDeps({
    dirs: {
      '/Applications': ['IDA Professional 9.4.app', 'IDA Professional 9.5.app'],
      '/home/u/Applications': ['IDA Professional 9.9.app'],
    },
    files: ['/Applications/IDA Professional 9.5.app/Contents/MacOS/ida'],
  })
  assert.equal(findIdaExecutable(deps), '/Applications/IDA Professional 9.5.app/Contents/MacOS/ida')

  const fallback = fakeIdaDeps({
    dirs: {
      '/Applications': ['IDA Professional 9.4.app'],
      '/home/u/Applications': ['IDA Professional 9.9.app'],
    },
    files: ['/home/u/Applications/IDA Professional 9.9.app/Contents/MacOS/ida'],
  })
  assert.equal(findIdaExecutable(fallback), '/home/u/Applications/IDA Professional 9.9.app/Contents/MacOS/ida')

  const linux = fakeIdaDeps({
    platform: 'linux',
    files: ['/opt/idapro/ida'],
  })
  assert.equal(findIdaExecutable(linux), '/opt/idapro/ida')

  assert.equal(findIdaExecutable(fakeIdaDeps()), undefined)
})

test('resolveIdaExecutable honours a configured path, auto discovery, and refuses bad paths', () => {
  const discovered = '/Applications/IDA Professional 9.5.app/Contents/MacOS/ida'
  const deps = fakeIdaDeps({
    dirs: { '/Applications': ['IDA Professional 9.5.app'] },
    files: ['/usr/local/bin/ida95', discovered],
  })
  assert.deepEqual(resolveIdaExecutable('/usr/local/bin/ida95', deps), {
    executable: '/usr/local/bin/ida95',
    via: 'configured',
  })
  assert.deepEqual(resolveIdaExecutable('   ', deps), {
    executable: discovered,
    via: 'discovery',
  })
  assert.deepEqual(resolveIdaExecutable('auto', deps), {
    executable: discovered,
    via: 'discovery',
  })
  assert.throws(() => resolveIdaExecutable('/nope/ida', deps), /not an existing file/)
  assert.throws(() => resolveIdaExecutable('auto', fakeIdaDeps()), /no IDA executable found/)
})

// ── open_in_ida ─────────────────────────────────────────────────────────────

test('parseOpenInIdaArgs accepts only a non-empty file_path', () => {
  assert.deepEqual(parseOpenInIdaArgs({ file_path: 'a.bin' }), { filePath: 'a.bin' })
  for (const bad of [{}, { file_path: '' }, { file_path: '  ' }, { file_path: 42 }]) {
    assert.throws(() => parseOpenInIdaArgs(bad), Error)
  }
})

test('open_in_ida executes: resolves, stats and launches the configured executable', async () => {
  const target = { displayPath: '/tmp/sample.bin' }
  const { ctx, calls } = fakeCtx()
  const deps = fakeIdaDeps({ files: ['/usr/bin/true'] })
  registerOpenInIdaTool(
    {
      ...ctx,
      fs: {
        resolve: async () => target,
        stat: async () => ({ type: 'file' }),
      },
    },
    { idaCommand: '/usr/bin/true' },
    deps,
  )
  const tool = calls.register[0]
  assert.equal(tool.name, 'open_in_ida')
  assert.deepEqual(tool.parameters.required, ['file_path'])

  const value = await tool.execute(
    { file_path: '/tmp/sample.bin' },
    { agent: undefined, signal: undefined },
  )
  assert.equal(value.launched, true)
  assert.equal(value.file, '/tmp/sample.bin')
  assert.equal(value.idaCommand, '/usr/bin/true')
  assert.equal(value.via, 'configured')
  assert.match(value.hint, /list_databases/)

  const rendered = tool.output.render({}, value)
  assert.equal(rendered.length, 1)
  assert.match(rendered[0].text, /launched IDA/)
})

test('open_in_ida prefers the idaAnalystLoader service over the static config', async () => {
  const target = { displayPath: '/tmp/sample.bin' }
  const { ctx, calls } = fakeCtx()
  const deps = fakeIdaDeps({ files: ['/usr/bin/true'] })
  registerOpenInIdaTool(
    {
      ...ctx,
      get: (serviceName) => (serviceName === 'idaAnalystLoader' ? { idaCommand: () => '/usr/bin/true' } : undefined),
      fs: { resolve: async () => target, stat: async () => ({ type: 'file' }) },
    },
    { idaCommand: '/nonexistent/ida' },
    deps,
  )
  const value = await calls.register[0].execute({ file_path: '/tmp/sample.bin' }, {})
  assert.equal(value.idaCommand, '/usr/bin/true')
})

test('open_in_ida reports a spawn failure instead of a false launch', async () => {
  // `spawn()` does not throw for a missing executable: it emits `error` later.
  // The tool must surface that as a failure, not report "launched".
  const target = { displayPath: '/tmp/sample.bin' }
  const executable = '/definitely/not/here/ida'
  const { ctx, calls } = fakeCtx()
  registerOpenInIdaTool(
    {
      ...ctx,
      fs: { resolve: async () => target, stat: async () => ({ type: 'file' }) },
    },
    { idaCommand: executable },
    fakeIdaDeps({ files: [executable] }),
  )

  await assert.rejects(
    () => calls.register[0].execute({ file_path: '/tmp/sample.bin' }, {}),
    /failed to launch IDA .*ENOENT/,
  )
})

test('open_in_ida refuses missing and non-regular files', async () => {
  const target = { displayPath: '/tmp/gone.bin' }
  const exec = {}
  const cases = [
    { stat: async () => undefined, message: /not found/ },
    { stat: async () => ({ type: 'directory' }), message: /not a regular file/ },
  ]
  for (const { stat, message } of cases) {
    const { ctx, calls } = fakeCtx()
    registerOpenInIdaTool(
      {
        ...ctx,
        fs: { resolve: async () => target, stat },
      },
      {},
      fakeIdaDeps({ files: ['/usr/bin/true'] }),
    )
    await assert.rejects(() => calls.register[0].execute({ file_path: '/tmp/gone.bin' }, exec), message)
  }
})
