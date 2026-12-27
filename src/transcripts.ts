// Parsers for Claude Code's session files. The format is internal to Claude Code and can change:
// every field is checked, and an unknown line is skipped.
import type { Activity, Status } from './protocol'
import { LineTail } from './tail'

export type Json = Record<string, unknown>

export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
export const text = (value: unknown): string => (typeof value === 'string' ? value : '')
export const number = (value: unknown): number => (typeof value === 'number' ? value : 0)

export function parse(line: string): Json | null {
  try {
    const value: unknown = JSON.parse(line)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

/** One line, at most `max` characters. */
export function brief(value: string, max = 160): string {
  const line = value.slice(0, max * 4).replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function blocks(entry: Json): Json[] {
  const content = isObject(entry.message) ? entry.message.content : null
  return Array.isArray(content) ? content.filter(isObject) : []
}

const time = (entry: Json): number => Date.parse(text(entry.timestamp)) || 0

const OUTCOMES: Record<string, Status> = {
  completed: 'done',
  failed: 'failed',
  killed: 'stopped',
  stopped: 'stopped'
}

export type Shell = {
  id: string
  title: string
  command: string
  output: string
  startedAt: number
}
export type Workflow = { taskId: string; runId: string; title: string; name: string; startedAt: number }
export type Outcome = { status: Status; at: number }

/** Background work launched from one session, read from its main transcript. */
export class SessionLog {
  readonly shells = new Map<string, Shell>()
  readonly workflows = new Map<string, Workflow>()
  readonly outcomes = new Map<string, Outcome>()
  private readonly commands = new Map<string, { command: string; title: string; at: number }>()
  private readonly tail: LineTail
  usedAt = 0

  constructor(path: string) {
    // Transcripts reach hundreds of MB; work older than the last 32 MB is not worth the wait.
    this.tail = new LineTail(path, (l) => this.line(l), () => this.reset(), 32 * 1024 * 1024)
  }

  read(): Promise<void> {
    return this.tail.read()
  }

  private reset(): void {
    this.shells.clear()
    this.workflows.clear()
    this.outcomes.clear()
    this.commands.clear()
  }

  private line(line: string): void {
    // Most lines are irrelevant and some are huge: look before parsing.
    const wanted =
      line.includes('"name":"Bash"') ||
      line.includes('"backgroundTaskId"') ||
      line.includes('"runId"') ||
      line.includes('"task_id"') ||
      line.includes('<task-notification>')
    const entry = wanted ? parse(line) : null
    if (!entry) return
    const at = time(entry)
    if (entry.type === 'assistant') {
      for (const block of blocks(entry)) {
        if (block.type !== 'tool_use' || block.name !== 'Bash' || !isObject(block.input)) continue
        const command = text(block.input.command)
        this.commands.set(text(block.id), {
          command: command.slice(0, 8000),
          title: brief(text(block.input.description) || command),
          at
        })
        if (this.commands.size > 200) this.commands.delete(this.commands.keys().next().value!)
      }
    } else if (entry.type === 'queue-operation') {
      if (entry.operation === 'enqueue') this.notification(text(entry.content), at)
    } else if (entry.type === 'user') {
      if (isObject(entry.origin) && entry.origin.kind === 'task-notification' && isObject(entry.message))
        this.notification(text(entry.message.content), at)
      if (isObject(entry.toolUseResult)) this.result(entry, entry.toolUseResult, at)
    }
  }

  private notification(content: string, at: number): void {
    // Only the envelope at the start counts: the body quotes output that may contain anything.
    const head = /^\s*<task-notification>\s*<task-id>([^<]+)<\/task-id>/.exec(content)
    const status = OUTCOMES[/<status>(\w+)<\/status>/.exec(content)?.[1] ?? '']
    if (head && status) this.outcomes.set(head[1]!, { status, at })
  }

  private result(entry: Json, result: Json, at: number): void {
    const shellId = text(result.backgroundTaskId)
    if (shellId) {
      const call = this.commands.get(text(blocks(entry)[0]?.tool_use_id))
      this.shells.set(shellId, {
        id: shellId,
        title: call?.title || `Command ${shellId}`,
        command: call?.command ?? '',
        output: text(result.backgroundOutputPath),
        startedAt: call?.at || at
      })
    }
    const runId = text(result.runId)
    if (runId && result.status === 'async_launched') {
      this.workflows.set(runId, {
        taskId: text(result.taskId),
        runId,
        title: brief(text(result.summary) || text(result.workflowName) || runId),
        name: text(result.workflowName),
        startedAt: at
      })
    }
    const stopped = text(result.task_id)
    if (stopped && text(result.message).startsWith('Successfully stopped'))
      this.outcomes.set(stopped, { status: 'stopped', at })
  }
}

const SUMMARY_FIELDS = ['description', 'command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt']

function summarize(input: unknown): string {
  if (!isObject(input)) return ''
  const field = SUMMARY_FIELDS.find((name) => text(input[name]))
  return brief(field ? text(input[field]) : JSON.stringify(input))
}

const MAX_MESSAGE = 6000
const MAX_TOOL_TEXT = 2000

const cut = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max)}\n…` : value

/** A tool call as a person would read it: the command itself, or one field per line. */
function toolInput(input: unknown): string {
  if (!isObject(input)) return ''
  const shown = text(input.command)
    ? text(input.command)
    : Object.entries(input)
        .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
        .join('\n')
  return cut(shown, MAX_TOOL_TEXT)
}

function toolOutput(content: unknown): string {
  if (typeof content === 'string') return cut(content, MAX_TOOL_TEXT)
  if (!Array.isArray(content)) return ''
  const parts = content.filter(isObject).map((part) => text(part.text) || `[${text(part.type)}]`)
  return cut(parts.join('\n'), MAX_TOOL_TEXT)
}

/** What one agent did, read from its own transcript. */
export class AgentLog {
  model = ''
  prompt = ''
  lastText = ''
  tokens = 0
  toolCalls = 0
  startedAt = 0
  lastAt = 0
  /** Oldest first, the newest 60. */
  activity: Activity[] = []
  private readonly tail: LineTail
  usedAt = 0

  constructor(path: string) {
    this.tail = new LineTail(path, (l) => this.line(l), () => this.reset())
  }

  read(): Promise<void> {
    return this.tail.read()
  }

  private reset(): void {
    this.prompt = this.lastText = ''
    this.tokens = this.toolCalls = this.startedAt = this.lastAt = 0
    this.activity = []
  }

  private add(item: Activity): void {
    this.activity.push(item)
    if (this.activity.length > 60) this.activity.shift()
  }

  private line(line: string): void {
    if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) return
    const entry = parse(line)
    if (!entry || !isObject(entry.message)) return
    if (entry.type !== 'assistant' && entry.type !== 'user') return
    const at = time(entry)
    this.startedAt ||= at
    this.lastAt = Math.max(this.lastAt, at)
    const message = entry.message
    if (entry.type === 'user') {
      if (!this.prompt) {
        const first = blocks(entry).find((block) => block.type === 'text')
        this.prompt = (text(message.content) || text(first?.text)).slice(0, 12000)
      }
      for (const block of blocks(entry)) {
        if (block.type !== 'tool_result') continue
        const call = this.activity.find((item) => item.id === block.tool_use_id)
        if (!call) continue
        call.state = block.is_error === true ? 'error' : 'ok'
        call.output = toolOutput(block.content)
      }
      return
    }
    this.model = text(message.model) || this.model
    if (isObject(message.usage)) {
      // The size of the latest turn, which is what Claude Code itself counts per agent.
      const u = message.usage
      this.tokens =
        number(u.input_tokens) +
        number(u.cache_read_input_tokens) +
        number(u.cache_creation_input_tokens) +
        number(u.output_tokens)
    }
    for (const [index, block] of blocks(entry).entries()) {
      if (block.type === 'tool_use') {
        this.toolCalls++
        this.add({
          id: text(block.id),
          at,
          kind: 'tool',
          name: text(block.name),
          summary: summarize(block.input),
          body: toolInput(block.input),
          output: '',
          state: 'running'
        })
      } else if (block.type === 'text' && text(block.text).trim()) {
        this.lastText = text(block.text).slice(0, 12000)
        this.add({
          id: `${text(entry.uuid)}:${index}`,
          at,
          kind: 'text',
          name: 'Message',
          summary: brief(text(block.text)),
          body: cut(text(block.text), MAX_MESSAGE),
          output: '',
          state: 'ok'
        })
      } else if (block.type === 'thinking' && text(block.thinking).trim()) {
        this.add({
          id: `${text(entry.uuid)}:${index}`,
          at,
          kind: 'thinking',
          name: 'Thinking',
          summary: brief(text(block.thinking)),
          body: cut(text(block.thinking), MAX_MESSAGE),
          output: '',
          state: 'ok'
        })
      }
    }
  }
}
