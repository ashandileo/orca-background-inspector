// Finds the background work Claude Code started from the open chat. Read only.
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { openClaudeSessions, orcaData } from './open-chat'
import type { AgentRow, Detail, Kind, Overview, Status, TaskRow } from './protocol'
import { readEnd } from './tail'
import { AgentLog, brief, number, parse, SessionLog, text, type Json } from './transcripts'

const DISCOVER_EVERY = 2000
const FORGET_AFTER = 30 * 60 * 1000
const MAX_FINISHED = 50
/** Orca refuses a text over 16 KiB. */
const MAX_TEXT = 14_000

type Live = { startedAt: number }
type Found = { id: string; path: string; dir: string; changedAt: number }
type Agent = { id: string; path: string; title: string; phase: string; status: Status; result: string }
type Task = TaskRow & {
  session: Found
  /** Agent transcript, shell output file or workflow run id. */
  source: string
  command: string
}

const list = (dir: string): Promise<string[]> => readdir(dir).catch(() => [])
const readJson = async (path: string): Promise<Json | null> =>
  parse(await readFile(path, 'utf8').catch(() => ''))

function clamp(value: string): string {
  const bytes = Buffer.from(value)
  if (bytes.length <= MAX_TEXT) return value
  return `${bytes.subarray(0, MAX_TEXT).toString('utf8').replace(/\uFFFD+$/, '')}\n…`
}

/** Drops colour codes and keeps the last state of a line redrawn with carriage returns. */
export function plain(output: string): string {
  return output
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?=[^\n])/g, '')
}

export function compact(value: number): string {
  if (value < 1000) return String(value)
  return value < 1e6 ? `${(value / 1000).toFixed(1)}k` : `${(value / 1e6).toFixed(1)}M`
}

function isAlive(pid: number): boolean {
  if (pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Claude's config folders: the default one and one per account Orca manages. */
export async function claudeHomes(): Promise<string[]> {
  const fixed = process.env.BACKGROUND_INSPECTOR_HOMES
  if (fixed) return fixed.split(delimiter)
  const profiles = join(orcaData(), 'claude-profiles')
  return [
    join(homedir(), '.claude'),
    ...(await list(profiles)).map((name) => join(profiles, name, 'home'))
  ]
}

export class Scanner {
  private found = new Map<string, Found>()
  private discoveredAt = 0
  private readonly sessions = new Map<string, SessionLog>()
  private readonly agents = new Map<string, AgentLog>()
  private tasks = new Map<string, Task>()
  private pending: Promise<Overview> | null = null

  /** Callers that overlap share one scan. */
  overview(): Promise<Overview> {
    this.pending ??= this.scan().finally(() => (this.pending = null))
    return this.pending
  }

  private async scan(): Promise<Overview> {
    const ids = await openClaudeSessions()
    const homes = await claudeHomes()
    const live = await this.liveSessions(homes)
    const age = Date.now() - this.discoveredAt
    if (ids.some((id) => !this.found.has(id)) && age > DISCOVER_EVERY) await this.discover(homes)

    const all: Task[] = []
    for (const id of ids) {
      const session = this.found.get(id)
      if (!session) continue
      const log = await this.sessionLog(session)
      all.push(...(await this.sessionTasks(session, log, live.get(id))))
    }
    all.sort(
      (a, b) =>
        Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt
    )
    this.tasks = new Map(all.map((task) => [task.key, task]))
    this.forget()
    const running = all.filter((t) => t.status === 'running').length
    const shown = all.slice(0, Math.min(running, 100) + MAX_FINISHED)
    return {
      running,
      tasks: shown.map(({ session: _s, source: _p, command: _c, ...row }) => row),
      hidden: all.length - shown.length
    }
  }

  private async liveSessions(homes: string[]): Promise<Map<string, Live>> {
    const live = new Map<string, Live>()
    for (const home of homes) {
      for (const name of await list(join(home, 'sessions'))) {
        // Only <pid>.json: the .key files beside them hold credentials.
        if (!/^\d+\.json$/.test(name)) continue
        const entry = await readJson(join(home, 'sessions', name))
        const id = text(entry?.sessionId)
        if (!entry || !id || !isAlive(number(entry.pid))) continue
        live.set(id, { startedAt: number(entry.startedAt) })
      }
    }
    return live
  }

  private async discover(homes: string[]): Promise<void> {
    // Orca links every account's projects folder to ~/.claude/projects: read each real one once.
    const roots = new Set<string>()
    for (const home of homes) {
      const root = await realpath(join(home, 'projects')).catch(() => null)
      if (root) roots.add(root)
    }
    const found = new Map<string, Found>()
    for (const root of roots) {
      for (const project of await list(root)) {
        const files = (await list(join(root, project))).filter((name) => name.endsWith('.jsonl'))
        await Promise.all(
          files.map(async (name) => {
            const path = join(root, project, name)
            const info = await stat(path).catch(() => null)
            const id = name.slice(0, -'.jsonl'.length)
            if (info && info.mtimeMs > (found.get(id)?.changedAt ?? 0))
              found.set(id, { id, path, dir: join(root, project, id), changedAt: info.mtimeMs })
          })
        )
      }
    }
    this.found = found
    this.discoveredAt = Date.now()
  }

  private async sessionLog(session: Found): Promise<SessionLog> {
    let log = this.sessions.get(session.path)
    if (!log) this.sessions.set(session.path, (log = new SessionLog(session.path)))
    log.usedAt = Date.now()
    await log.read()
    return log
  }

  private async agentLog(path: string): Promise<AgentLog> {
    let log = this.agents.get(path)
    if (!log) this.agents.set(path, (log = new AgentLog(path)))
    log.usedAt = Date.now()
    await log.read()
    return log
  }

  private forget(): void {
    for (const logs of [this.sessions, this.agents])
      for (const [path, log] of logs) if (Date.now() - log.usedAt > FORGET_AFTER) logs.delete(path)
  }

  private async sessionTasks(session: Found, log: SessionLog, live?: Live): Promise<Task[]> {
    // Background work dies with its process, so work older than a resumed session has ended.
    const open = (startedAt: number): Status =>
      live && startedAt >= live.startedAt - 1000 ? 'running' : 'ended'
    const task = (
      kind: Kind,
      id: string,
      title: string,
      startedAt: number,
      status: Status,
      endedAt: number | null,
      source: string
    ): Task => ({
      key: `${session.id}/${kind}/${id}`,
      kind,
      title,
      startedAt,
      status,
      endedAt: status === 'running' ? null : endedAt,
      note: '',
      session,
      source,
      command: ''
    })
    const tasks: Task[] = []

    for (const shell of log.shells.values()) {
      const outcome = log.outcomes.get(shell.id)
      const status = outcome?.status ?? open(shell.startedAt)
      const row = task('shell', shell.id, shell.title, shell.startedAt, status, outcome?.at ?? null, shell.output)
      row.command = shell.command
      tasks.push(row)
    }

    for (const flow of log.workflows.values()) {
      const saved = await readJson(join(session.dir, 'workflows', `${flow.runId}.json`))
      const outcome = log.outcomes.get(flow.taskId)
      const status: Status =
        outcome?.status ?? (saved?.status === 'completed' ? 'done' : open(flow.startedAt))
      const endedAt = outcome?.at ?? (saved ? number(saved.startTime) + number(saved.durationMs) : null)
      const row = task('workflow', flow.runId, flow.title, flow.startedAt, status, endedAt, flow.runId)
      if (status === 'running') {
        const agents = await this.workflowAgents(session, flow.runId, status)
        const done = agents.filter((a) => a.status === 'done').length
        const phases = new Set(agents.filter((a) => a.status === 'running').map((a) => a.phase))
        let tokens = 0
        for (const agent of agents) tokens += (await this.agentLog(agent.path)).tokens
        row.note = [
          `${done}/${agents.length} agents done`,
          [...phases].filter(Boolean).join(', '),
          `${compact(tokens)} tokens`
        ]
          .filter(Boolean)
          .join(' · ')
      } else if (saved) {
        row.note = `${number(saved.agentCount)} agents · ${compact(number(saved.totalTokens))} tokens`
      }
      tasks.push(row)
    }

    const dir = join(session.dir, 'subagents')
    for (const name of await list(dir)) {
      const id = /^agent-(.+)\.meta\.json$/.exec(name)?.[1]
      if (!id) continue
      const path = join(dir, `agent-${id}.jsonl`)
      const [meta, info] = await Promise.all([
        readJson(join(dir, name)),
        stat(path).catch(() => null)
      ])
      if (!meta || !info) continue
      const startedAt = info.birthtimeMs || info.mtimeMs
      const outcome = log.outcomes.get(id)
      const status = outcome?.status ?? (meta.finished === true ? 'done' : open(startedAt))
      const title = brief(text(meta.description) || text(meta.agentType) || `Agent ${id}`)
      const row = task('agent', id, title, startedAt, status, outcome?.at ?? info.mtimeMs, path)
      if (status === 'running') {
        const agent = await this.agentLog(path)
        const last = agent.activity.at(-1)
        row.note = last ? brief(`${last.name}: ${last.summary}`, 120) : 'Starting'
      }
      tasks.push(row)
    }
    return tasks
  }

  private async workflowAgents(session: Found, runId: string, run: Status): Promise<Agent[]> {
    const dir = join(session.dir, 'subagents', 'workflows', runId)
    const agents = new Map<string, Agent>()
    const journal = await readFile(join(dir, 'journal.jsonl'), 'utf8').catch(() => '')
    for (const line of journal.split('\n')) {
      const entry = parse(line)
      const id = text(entry?.agentId)
      if (!entry || !/^[\w-]+$/.test(id)) continue
      if (entry.type === 'started') {
        agents.set(id, {
          id,
          path: join(dir, `agent-${id}.jsonl`),
          title: brief(text(entry.label) || id),
          phase: text(entry.phase),
          status: run === 'running' ? 'running' : 'ended',
          result: ''
        })
      } else if (entry.type === 'result') {
        const agent = agents.get(id)
        if (!agent) continue
        agent.status = 'done'
        agent.result =
          typeof entry.result === 'string' ? entry.result : JSON.stringify(entry.result ?? '', null, 2)
      }
    }
    return [...agents.values()]
  }

  /** `key` is a task's key, or `<workflow key>/<agent id>` for an agent inside a workflow. */
  async detail(key: string): Promise<Detail | null> {
    await this.overview()
    const task = this.tasks.get(key)
    if (task?.kind === 'shell') return this.shellDetail(task)
    if (task?.kind === 'workflow') return this.workflowDetail(task)
    if (task?.kind === 'agent') {
      return this.agentDetail(key, task.title, task.status, task.source, '', '')
    }
    const cut = key.lastIndexOf('/')
    const parent = this.tasks.get(key.slice(0, cut))
    if (parent?.kind !== 'workflow') return null
    const agents = await this.workflowAgents(parent.session, parent.source, parent.status)
    const agent = agents.find((a) => a.id === key.slice(cut + 1))
    return agent
      ? this.agentDetail(key, agent.title, agent.status, agent.path, agent.phase, agent.result)
      : null
  }

  private async shellDetail(task: Task): Promise<Detail> {
    const output = task.source ? await readEnd(task.source, 12_000) : null
    return {
      ...base(task),
      facts: [{ label: 'Output file', value: task.source || 'Not recorded' }],
      input: clamp(task.command),
      output: output === null ? 'The output file is gone.' : clamp(plain(output))
    }
  }

  private async workflowDetail(task: Task): Promise<Detail> {
    const agents = await this.workflowAgents(task.session, task.source, task.status)
    const rows: AgentRow[] = []
    for (const agent of agents) {
      const log = await this.agentLog(agent.path)
      const last = log.activity.at(-1)
      rows.push({
        key: `${task.key}/${agent.id}`,
        title: agent.title,
        phase: agent.phase,
        status: agent.status,
        tokens: log.tokens,
        toolCalls: log.toolCalls,
        last: last && agent.status === 'running' ? brief(`${last.name}: ${last.summary}`, 120) : ''
      })
    }
    return {
      ...base(task),
      facts: [
        { label: 'Agents done', value: `${rows.filter((a) => a.status === 'done').length}/${rows.length}` },
        { label: 'Tokens', value: compact(rows.reduce((sum, a) => sum + a.tokens, 0)) },
        { label: 'Tool calls', value: String(rows.reduce((sum, a) => sum + a.toolCalls, 0)) }
      ],
      agents: rows
    }
  }

  private async agentDetail(
    key: string,
    title: string,
    status: Status,
    path: string,
    phase: string,
    result: string
  ): Promise<Detail> {
    const log = await this.agentLog(path)
    const info = await stat(path).catch(() => null)
    const facts = [
      { label: 'Phase', value: phase },
      { label: 'Model', value: log.model },
      { label: 'Tokens', value: compact(log.tokens) },
      { label: 'Tool calls', value: String(log.toolCalls) }
    ]
    return {
      key,
      kind: 'agent',
      title,
      status,
      startedAt: log.startedAt || info?.birthtimeMs || Date.now(),
      endedAt: status === 'running' ? null : log.lastAt || null,
      facts: facts.filter((fact) => fact.value),
      agents: [],
      activity: log.activity
        .map((item) => ({
          ...item,
          body: clamp(item.body),
          output: clamp(plain(item.output)),
          // A call without a logged result is only running while its agent is.
          state: item.state === 'running' && status !== 'running' ? ('ok' as const) : item.state
        }))
        .reverse(),
      input: clamp(log.prompt),
      output: clamp(result || log.lastText)
    }
  }
}

function base(task: Task): Detail {
  const { key, kind, title, status, startedAt, endedAt } = task
  return { key, kind, title, status, startedAt, endedAt, facts: [], agents: [], activity: [], input: '', output: '' }
}
