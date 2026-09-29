/**
 * Preflight for this bundle: prove that the patch's declaration is well formed
 * and that every child row it names can actually load in the target profile.
 *
 * Why not just install it? The preset registry CATCHES an activation failure and
 * keeps the declaration row `active` — the diagnostic surfaces in the GUI's
 * preset picker instead. So a successful install proves very little on its own.
 * This script checks the three things that would break a mount:
 *   1. the YAML parses and the inserted row is shaped as the Loader expects;
 *   2. the child entry list passes the registry's own validator;
 *   3. every child module resolves from the profile, and its `config` passes the
 *      package's own schemastery `Config` schema.
 *
 * Usage:
 *   node test/preflight.mjs [profileDir]
 *   node test/preflight.mjs "$DSH_HOME/profiles/web"
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const bundleDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const profileDir = resolve(
  process.argv[2] ?? process.env.DSH_PROFILE_DIR ?? join(homedir(), '.dsh', 'profiles', 'web'),
)
/**
 * Resolve exactly as code living in the profile would: `import.meta.resolve`
 * ignores a parent argument outside an experimental flag, so the profile's own
 * `node_modules` chain is walked through a `createRequire` anchored in it.
 * Every package here publishes a `default` export condition, so the require
 * resolver and the ESM loader agree on the entry point.
 */
const requireFromProfile = createRequire(join(profileDir, 'noop.js'))

const failures = []
const notes = []

function check(condition, message) {
  if (condition) notes.push(`ok   ${message}`)
  else failures.push(message)
}

/** Import one specifier as the profile resolves it. */
async function importFrom(specifier) {
  const resolved = requireFromProfile.resolve(specifier)
  return { module: await import(pathToFileURL(resolved).href), resolved }
}

// ── dependencies ────────────────────────────────────────────────────────────
const { module: yamlModule, resolved: yamlUrl } = await importFrom('yaml')
const YAML = yamlModule.default

/**
 * The registry's validator is the exact code the Loader's declaration path runs.
 * It lives in the dsh installation, which the profile does not always link
 * directly, so locate it beside the resolved `yaml` and fall back to an
 * equivalent structural check when that layout ever changes.
 */
async function loadEntryListProblem() {
  // The resolved `yaml` may sit in the profile's own node_modules or in the
  // installation's; the registry lives in the installation's, so try the
  // innermost and then the outermost `node_modules` beside it.
  const candidates = []
  for (const index of [yamlUrl.lastIndexOf('/node_modules/'), yamlUrl.indexOf('/node_modules/')]) {
    if (index < 0) continue
    const root = `${yamlUrl.slice(0, index)}/node_modules`
    if (!candidates.includes(root)) candidates.push(root)
  }
  for (const root of candidates) {
    try {
      const entry = await import(`${root}/@deepseek-ai/dsh-agent-preset-registry/lib/index.js`)
      notes.push('ok   validator: registry entryListProblem')
      return entry.entryListProblem
    } catch {
      // try the next candidate root
    }
  }
  notes.push('warn validator: registry unavailable, using the local structural check')
  return function localEntryListProblem(rows, at = '') {
    if (!Array.isArray(rows)) return `${at || 'composition'} must be a top-level list of plugin rows`
    for (const [index, row] of rows.entries()) {
      const label = `${at || ''}row ${String(index + 1)}`.trim()
      if (typeof row !== 'object' || row === null || Array.isArray(row)) return `${label} is not a plugin row (expected a map with a "name")`
      if (typeof row.name !== 'string' || row.name === '') return `${label} names no plugin (a "name" string is required)`
      if (row.group === true) {
        const nested = localEntryListProblem(row.config, `${label} `)
        if (nested !== undefined) return nested
      }
    }
    return undefined
  }
}

const entryListProblem = await loadEntryListProblem()

// ── 1. patch shape ──────────────────────────────────────────────────────────
const patch = YAML.parse(readFileSync(join(bundleDir, 'cordis.patch.yml'), 'utf8'))
check(Array.isArray(patch) && patch.length === 1, 'patch is a one-entry list')

const layer = patch[0]
check(Array.isArray(layer?.insert) && layer.insert.length === 1, 'patch inserts exactly one row')

const row = layer?.insert?.[0]
check(row?.name === '@deepseek-ai/dsh-agent-preset', `inserted row declares @deepseek-ai/dsh-agent-preset (got ${String(row?.name)})`)
check(typeof row?.id === 'string' && row.id.length > 0, 'inserted row has a Loader id')

const config = row?.config
check(typeof config?.id === 'string' && /^[a-z0-9-]+$/.test(config.id), `preset id is lowercase-kebab (got ${String(config?.id)})`)
check(typeof config?.name === 'string' && config.name.length > 0, 'preset has a display name')
check(typeof config?.description === 'string' && config.description.length > 0, 'preset has a description')
check(Number.isInteger(config?.order), 'preset has an integer roster order')

// ── 2. child entry list ─────────────────────────────────────────────────────
const problem = entryListProblem(config?.plugins)
check(problem === undefined, `child entry list is valid${problem === undefined ? '' : ` — ${problem}`}`)

// ── 3. every child module loads and its config validates ────────────────────
/** Rows nested inside `cordis:group` entries, flattened for validation. */
function flatten(rows, at = '') {
  const flat = []
  for (const [index, child] of (Array.isArray(rows) ? rows : []).entries()) {
    const label = child?.id ?? `${at}[${index}]`
    flat.push({ label, child })
    if (child?.group === true) flat.push(...flatten(child.config, `${label}/`))
  }
  return flat
}

let scopeRow
for (const { label, child } of flatten(config?.plugins)) {
  const moduleName = child?.name
  if (typeof moduleName !== 'string' || moduleName.length === 0) {
    failures.push(`child ${label} names no module`)
    continue
  }
  if (moduleName.startsWith('cordis:')) {
    notes.push(`skip ${label}: loader built-in ${moduleName}`)
    continue
  }
  if (child.disabled === true) {
    notes.push(`skip ${label}: disabled row ${moduleName}`)
    continue
  }
  let plugin
  try {
    const imported = await importFrom(moduleName)
    plugin = imported.module
    notes.push(`ok   ${label}: ${moduleName}`)
  } catch (error) {
    failures.push(`child ${label}: ${moduleName} does not resolve — ${String(error?.message ?? error)}`)
    continue
  }
  if (moduleName.includes('ida-analyst')) scopeRow = { label, plugin, config: child.config }
  const schema = plugin?.default?.Config ?? plugin?.Config
  if (schema === undefined || child.config === undefined) continue
  try {
    schema(child.config)
    notes.push(`ok   ${label}: config passes ${moduleName}'s Config schema`)
  } catch (error) {
    failures.push(`child ${label}: config rejected by ${moduleName} — ${String(error?.message ?? error)}`)
  }
}

// ── the enforcement plugin specifically ─────────────────────────────────────
check(scopeRow !== undefined, 'the enforcement plugin row resolves to a module')
if (scopeRow !== undefined) {
  const policy = scopeRow.plugin.buildPolicy(scopeRow.config)
  check(policy.enforce === true, 'enforcement is on')
  check(policy.hideForeignTools === true, 'foreign-tool hiding is on')
  check(
    policy.allowedPrefixes.includes(`mcp__${scopeRow.config.serverName}__`),
    'the configured MCP namespace is inside the allowed surface',
  )
  check(typeof scopeRow.plugin.apply === 'function', 'the enforcement plugin exports apply()')
}

for (const line of notes) console.log(line)
if (failures.length > 0) {
  console.error(`\n${failures.length} preflight failure(s):`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(`\npreflight passed against ${profileDir}`)
