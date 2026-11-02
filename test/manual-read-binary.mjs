// Manual integration check: run read_binary against the REAL dsh-fs-local
// backend from the installed DSH checkout (not the unit-test mock).
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerReadBinaryTool, parseReadBinaryArgs, formatHexDump } from '../scope.mjs'

const DSH = '/Users/macq/.nvm/versions/node/v24.14.1/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai'
const { LocalFileSystem } = await import(`${DSH}/dsh-fs-local/lib/index.js`)
const { Context } = await import(`${DSH}/cordis/lib/index.js`)

const dir = mkdtempSync(join(tmpdir(), 'read-binary-it-'))
// 0x00-0xFF x4 + a trailing partial row: 1029 bytes
const bytes = new Uint8Array(1029)
for (let i = 0; i < 1024; i++) bytes[i] = i & 0xff
bytes[1024] = 0xde; bytes[1025] = 0xad; bytes[1026] = 0xbe; bytes[1027] = 0xef; bytes[1028] = 0x21
const binPath = join(dir, 'sample.bin')
writeFileSync(binPath, bytes)
mkdirSync(join(dir, 'sub'))

let registered
const host = new Context()
const ctx = {
  tools: { register: (def) => { registered = def } },
  fs: new LocalFileSystem(host, { cwd: dir, diffBasisMaxBytes: 10 * 1024 * 1024 }),
}
registerReadBinaryTool(ctx)

const exec = {} // no agent -> backend-default path resolution
let failed = 0
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'ok' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`)
  if (!cond) failed++
}

// 1. default window from offset 0
const r1 = await registered.execute({ file_path: 'sample.bin' }, exec)
check('default window: 4096-byte request clamps to file size', r1.length === 1029 && r1.size === 1029, `length=${r1.length}`)
check('default window: eof=true', r1.eof === true)
check('default window: absolute display path', r1.path === binPath, r1.path)
check('default window: dump line count', r1.dump.split('\n').length === Math.ceil(1029 / 16))
check('default window: header hex of row 1', r1.dump.startsWith('00000000  00 01 02 03 04 05 06 07  08 09 0a 0b 0c 0d 0e 0f  |........|........|'.slice(0, 65).slice(0, 65)) || r1.dump.startsWith('00000000  00 01 02 03 04 05 06 07'), r1.dump.split('\n')[0])

// 2. paging: offset 1008 (0x3F0), length 32 -> 21 bytes to EOF
const r2 = await registered.execute({ file_path: 'sample.bin', offset: 1008, length: 32 }, exec)
check('paging: returns 21 bytes to EOF, eof=true', r2.length === 21 && r2.eof === true)
check('paging: first row base 0x3f0', r2.dump.split('\n')[0].startsWith('000003f0'), r2.dump.split('\n')[0])
check('paging: marker bytes present', r2.dump.includes('de ad be ef 21'), r2.dump.split('\n')[1] ?? '')

// 3. mid-file window: eof=false, next offset echoed
const r3 = await registered.execute({ file_path: 'sample.bin', offset: 16, length: 16 }, exec)
check('mid-file: eof=false', r3.eof === false)
check('mid-file: ASCII column decodes', r3.dump.split('\n')[0].includes('|................|'), r3.dump.split('\n')[0])

// 4. relative path resolution + subdirectory
writeFileSync(join(dir, 'sub', 's2.bin'), Buffer.from([1, 2, 3]))
const r4 = await registered.execute({ file_path: 'sub/s2.bin' }, exec)
check('relative path in subdirectory', r4.length === 3 && r4.size === 3, r4.path)

// 5. error paths
let threw = ''
try { await registered.execute({ file_path: 'missing.bin' }, exec) } catch (e) { threw = e.message }
check('missing file -> thrown error', threw.includes('not found'), threw)
threw = ''
try { await registered.execute({ file_path: 'sub' }, exec) } catch (e) { threw = e.message }
check('directory -> "not a regular file"', threw.includes('not a regular file'), threw)
threw = ''
try { await registered.execute({ file_path: 'sample.bin', length: 99999 }, exec) } catch (e) { threw = e.message }
check('length > 65536 rejected', threw.includes('65536'), threw)
threw = ''
try { await registered.execute({ file_path: '' }, exec) } catch (e) { threw = e.message }
check('empty file_path rejected', threw.includes('non-empty'), threw)
threw = ''
try { await registered.execute({ file_path: 'sample.bin', offset: -1 }, exec) } catch (e) { threw = e.message }
check('negative offset rejected', threw.includes('non-negative'), threw)

// 6. execute() honours a workingDirectory service when exec.agent is set
const ctx2 = {
  tools: { register: (def) => { registered = def } },
  fs: ctx.fs,
  workingDirectory: { ensure: async () => dir },
}
registerReadBinaryTool(ctx2)
const r5 = await registered.execute({ file_path: 'sample.bin', offset: 0, length: 8 }, { agent: { id: 'agent-x' } })
check('agent cwd via workingDirectory service', r5.length === 8 && r5.path === binPath, r5.path)

// 7. render() output shape
const parts = registered.output.render({ file_path: 'x' }, r5)
check('render returns one text part', Array.isArray(parts) && parts.length === 1 && typeof parts[0].text === 'string')

rmSync(dir, { recursive: true, force: true })
console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
