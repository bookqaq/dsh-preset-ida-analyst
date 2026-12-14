/**
 * Launch-command parsing shared by this bundle's host halves.
 *
 * The bundle exposes one command line — the executable that starts the IDA
 * Assist MCP bridge (`assist --mcp`) — and the preset's MCP wrapper turns that
 * line into the `command` / `args` pair the official MCP client expects. Only
 * the parts of a POSIX shell the setting needs are implemented: whitespace
 * separates tokens, single and double quotes group them, and a backslash
 * escapes the next character outside single quotes. No expansion, globbing, or
 * operators are performed, because `@deepseek-ai/dsh-mcp-client` spawns the
 * executable directly instead of through a shell. A leading `~` is expanded
 * from the home directory, because the IDA user directory lives there by
 * default and asking users to spell an absolute path adds nothing.
 *
 * @module @bookqaq/dsh-ida-analyst-preset/launch
 */
import { homedir } from 'node:os'

/**
 * The default bridge command: the stdio MCP server shipped by Hex-Rays IDA
 * Assist inside the IDA user directory. Computed at module load so the default
 * works on any macOS/Linux account without hand editing; Windows installations
 * override it once on the bundle's settings page.
 */
export const DEFAULT_LAUNCH_COMMAND = `${homedir()}/.idapro/plugins/assist/bin/assist --mcp`

/**
 * Expand a leading `~` or `~/` to the user's home directory.
 *
 * @param {string} token - one command-line token.
 * @returns {string} the token with a leading tilde resolved.
 */
function expandTilde(token) {
  if (token === '~') return homedir()
  if (token.startsWith('~/')) return `${homedir()}${token.slice(1)}`
  return token
}

/**
 * Split a command line into tokens.
 *
 * @param {string} text - the command line as the settings page stored it.
 * @returns {string[]} the tokens, empty when the line holds no argument.
 * @throws {Error} when a quote is left open, so the settings form can refuse it.
 */
export function tokenizeCommandLine(text) {
  const tokens = []
  let current = ''
  let quoted = null
  let started = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted !== null) {
      if (character === quoted) {
        quoted = null
        continue
      }
      // Double quotes accept a backslash escape; single quotes stay literal.
      if (character === '\\' && quoted === '"' && index + 1 < text.length) current += text[++index]
      else current += character
      continue
    }
    if (character === '\'' || character === '"') {
      quoted = character
      started = true
      continue
    }
    if (character === '\\' && index + 1 < text.length) {
      current += text[++index]
      started = true
      continue
    }
    if (character === ' ' || character === '\t' || character === '\n' || character === '\r') {
      if (started) tokens.push(current)
      current = ''
      started = false
      continue
    }
    current += character
    started = true
  }
  if (quoted !== null) throw new Error(`unterminated ${quoted === '"' ? 'double' : 'single'} quote`)
  if (started) tokens.push(current)
  return tokens
}

/**
 * Turn a configured command line into the executable and its arguments, with a
 * leading tilde expanded on the executable.
 *
 * @param {string} text - the command line as the settings page stored it.
 * @returns {{ command: string, args: string[] }} what the MCP client spawns.
 * @throws {Error} when the line has no executable or unbalanced quotes.
 */
export function parseLaunchCommand(text) {
  const tokens = tokenizeCommandLine(String(text ?? ''))
  const command = tokens[0]
  if (command === undefined) throw new Error('the command line is empty')
  return { command: expandTilde(command), args: tokens.slice(1).map(expandTilde) }
}
