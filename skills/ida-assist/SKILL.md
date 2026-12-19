---
name: ida-assist
description: 'Use whenever the user mentions IDA, IDA Pro, ida-assist or IDA Assist, or asks anything about a binary: opening or analyzing a DLL, EXE, ELF, Mach-O or firmware image, or an .i64/.idb database; decompile, disassemble, xrefs, call graphs, strings, types and structs, renaming, comments, patching, emulation — even when they do not name the bridge at all. The IDA Assist MCP tools are NOT in this agent catalog — delegate with the `ida_task` tool, which loads them in an ida-analyst child agent.'
whenToUse: 'Trigger on requests like: 打开/分析某个二进制, 在 IDA 里看这个程序, 反编译, 反汇编, 交叉引用/xrefs, 找字符串, 恢复结构体或类型, 重命名/加注释, 打补丁, 模拟执行, or "analyze this binary/DLL/EXE/firmware". Do NOT use for: plain text or log files (read them directly), or tasks where no binary or database file is involved.'
---

# IDA Assist — on-demand delegation

The IDA Assist MCP tools (`mcp__ida-assist__*`) and the preset's own
`open_in_ida` / `read_binary` tools are **not** in this agent's catalog. They
live inside the `ida-analyst` agent preset and load only for the child that
needs them, so this session's tool context stays small.

- Never call or invent `mcp__ida-assist__*` tools here.
- Load the IDA capability with one `ida_task` call.

## How to delegate

One call, one self-contained task. The child does **not** see this
conversation, so put everything it needs in `prompt`:

- The exact path of the binary or IDA database (`.i64`/`.idb`) to analyze.
- The question to answer or the change to make, as ordered steps.
- The success criterion and the exact facts to report back: findings with
  addresses, names and strings verbatim, what was changed and how to undo it.
- Constraints: read-only unless the user asked for a change, which database
  to use when several are open, and that IDA stays open afterwards.

Example:

```
ida_task(
  description: "Locate license check",
  prompt: "Analyze /path/to/sample.dll in IDA. Find the license-validation
          routine: start from the 'license expired' string, follow the xrefs
          to its callers, and decompile them. Report the function addresses,
          the decisive comparisons, and your conclusion. Read-only: rename
          or patch nothing, leave IDA open."
)
```

## What the child does

It opens the file in IDA itself when no running instance already has it
(`open_in_ida`), waits out the auto-analysis, and then works through the
`mcp__ida-assist__*` bridge: decompile, disassemble, xrefs, strings, types,
renaming, comments, patching, emulation. When IDA Assist needs the user — a
first-use client approval, a dialog IDA shows — the child asks through its own
question tool and waits. It returns only its final report, not the
intermediate steps; give it a task that fits one report.

IDA keeps the database open between delegations, so follow-up tasks are
cheap: repeat the file path so the child pins the right database, and state
what earlier delegations already established instead of asking it to
rediscover it. Never ask a delegation to close or kill IDA — an unclean exit
leaves the database unpacked and degrades the next open. Ask for a change to
be narrow (`rename`, `add_comment`, `set_type`) and demand the undo path in
the report.

## When NOT to delegate

- Plain text, logs, or a saved report: read them directly — far cheaper than
  a child agent.
- Split a big analysis into a few focused delegations rather than one vague
  prompt; each one returns a report you can steer from.

## Fallback

If `ida_task` is not in your tool catalog, the bundle providing the
`ida-analyst` preset is not installed in this profile. Say so plainly and
tell the user the IDA analyst preset needs to be installed — do not improvise
binary analysis another way.
