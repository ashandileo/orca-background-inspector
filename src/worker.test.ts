import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, assert, mountWorker, test } from 'orca/testing'
import { plain } from './scanner'
import { LineTail } from './tail'
import * as main from './worker'

type Worker = Awaited<ReturnType<typeof mountWorker>>
let worker: Worker | undefined
let home = ''
const realCli = process.env.ORCA_CLI_COMMAND
const realData = process.env.ORCA_USER_DATA_PATH
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  delete process.env.BACKGROUND_INSPECTOR_HOMES
  if (realData === undefined) delete process.env.ORCA_USER_DATA_PATH
  else process.env.ORCA_USER_DATA_PATH = realData
  if (realCli === undefined) delete process.env.ORCA_CLI_COMMAND
  else process.env.ORCA_CLI_COMMAND = realCli
  if (home) await rm(home, { recursive: true, force: true })
  home = ''
})

const at = new Date().toISOString()
const lines = (...entries: unknown[]) => entries.map((e) => `${JSON.stringify(e)}\n`).join('')
const bash = (id: string, command: string) => ({
  type: 'assistant',
  timestamp: at,
  message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }
})
const started = (id: string, backgroundTaskId: string, output: string) => ({
  type: 'user',
  timestamp: at,
  message: { content: [{ type: 'tool_result', tool_use_id: id }] },
  toolUseResult: { backgroundTaskId, backgroundOutputPath: output }
})

/** Orca's saved state with two chats, c1 (Claude session s1) and c2 (s2), and a file tab. */
async function openTab(tab: string) {
  process.env.ORCA_USER_DATA_PATH = home
  const profile = join(home, 'profiles', 'p')
  await mkdir(profile, { recursive: true })
  await writeFile(join(home, 'orca-profile-index.json'), JSON.stringify({ activeProfileId: 'p' }))
  const parts: [string[], unknown][] = [
    [['activeWorkspaceKey'], 'worktree:w'],
    [['activeGroupIdByWorktree', 'w'], 'g'],
    [['tabGroups', 'w'], [{ id: 'g', activeTabId: tab }]],
    [
      ['unifiedTabs', 'w'],
      [
        { id: 't1', entityId: 'c1', contentType: 'agent-session', lastFocusedAt: 2 },
        { id: 't2', entityId: 'c2', contentType: 'agent-session', lastFocusedAt: 1 },
        { id: 'file', entityId: 'x', contentType: 'editor', lastFocusedAt: 3 }
      ]
    ]
  ]
  const state = new DatabaseSync(join(profile, 'profile-state.db'))
  state.exec(
    'CREATE TABLE IF NOT EXISTS profile_state_document_parts (domain TEXT, part_key TEXT, payload TEXT, PRIMARY KEY (domain, part_key))'
  )
  for (const [key, value] of parts)
    state
      .prepare("INSERT OR REPLACE INTO profile_state_document_parts VALUES ('workspaceSession', ?, ?)")
      .run(JSON.stringify(key), JSON.stringify(value))
  state.close()
  const chats = new DatabaseSync(join(home, 'agent-session-domain.db'))
  chats.exec('CREATE TABLE IF NOT EXISTS agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT)')
  for (const n of [1, 2])
    chats
      .prepare('INSERT OR REPLACE INTO agent_session_records VALUES (?, ?)')
      .run(`c${n}`, JSON.stringify({ providerHandleChain: [{ handle: { provider: 'claude', sessionId: `s${n}` } }] }))
  chats.close()
}

/** A Claude home with one session: two shells, a workflow of two agents and a finished subagent. */
async function session(pid: number) {
  home = await mkdtemp(join(tmpdir(), 'inspector-'))
  process.env.BACKGROUND_INSPECTOR_HOMES = home
  const project = join(home, 'projects', '-work-app')
  const run = join(project, 's1', 'subagents', 'workflows', 'wf_1')
  await mkdir(run, { recursive: true })
  await mkdir(join(home, 'sessions'))
  await writeFile(
    join(home, 'sessions', `${pid}.json`),
    JSON.stringify({ pid, sessionId: 's1', name: 'My chat', cwd: '/work/app', startedAt: Date.now() - 60_000 })
  )
  const output = join(home, 'b1.output')
  await writeFile(output, '\u001b[32mready\u001b[0m\n10%\r100%\n')
  const main = join(project, 's1.jsonl')
  await writeFile(
    main,
    lines(
      bash('t1', 'npm run dev'),
      started('t1', 'b1', output),
      bash('t2', 'npm test'),
      started('t2', 'b2', output),
      {
        type: 'user',
        timestamp: at,
        message: { content: [] },
        toolUseResult: { status: 'async_launched', taskId: 'w1', runId: 'wf_1', summary: 'Study it' }
      }
    )
  )
  await writeFile(
    join(run, 'journal.jsonl'),
    lines(
      { type: 'started', agentId: 'a1', label: 'look', phase: 'Research' },
      { type: 'started', agentId: 'a2', label: 'check', phase: 'Verify' },
      { type: 'result', agentId: 'a1', result: { found: 1 } }
    )
  )
  const agent = lines(
    { type: 'user', timestamp: at, message: { content: 'Do the check' } },
    {
      type: 'assistant',
      timestamp: at,
      message: {
        model: 'm',
        usage: { input_tokens: 1000, output_tokens: 500 },
        content: [{ type: 'tool_use', id: 'x', name: 'Read', input: { file_path: 'a.ts' } }]
      }
    }
  )
  for (const id of ['a1', 'a2']) await writeFile(join(run, `agent-${id}.jsonl`), agent)
  const sub = join(project, 's1', 'subagents')
  await writeFile(join(sub, 'agent-s.jsonl'), agent)
  await writeFile(join(sub, 'agent-s.meta.json'), JSON.stringify({ description: 'Review', finished: true }))
  await openTab('t1')
  return { main }
}

test('reports live work, its details, and its end', async () => {
  const { main: transcript } = await session(process.pid)
  await appendFile(
    transcript,
    lines({
      type: 'queue-operation',
      operation: 'enqueue',
      timestamp: at,
      content:
        '<task-notification>\n<task-id>b2</task-id>\n<status>failed</status>\n<summary>x</summary>\n</task-notification>'
    })
  )
  worker = await mountWorker(main)
  const { running, tasks } = await worker.request('overview.get')
  assert.equal(running, 2)
  const status = Object.fromEntries(tasks.map((t) => [t.title, t.status]))
  assert.deepEqual(status, { 'npm run dev': 'running', 'npm test': 'failed', 'Study it': 'running', Review: 'done' })
  const flow = tasks.find((t) => t.kind === 'workflow')!
  assert.equal(flow.note, '1/2 agents done · Verify · 3.0k tokens')

  const detail = (await worker.request('detail.get', { key: flow.key }))!
  assert.deepEqual(detail.agents.map((a) => [a.title, a.status]), [['look', 'done'], ['check', 'running']])
  const agent = (await worker.request('detail.get', { key: detail.agents[1]!.key }))!
  assert.equal(agent.input, 'Do the check')
  assert.deepEqual(agent.activity.map((a) => [a.name, a.summary, a.state]), [['Read', 'a.ts', 'running']])
  const agentFile = join(home, 'projects', '-work-app', 's1', 'subagents', 'workflows', 'wf_1', 'agent-a2.jsonl')
  await appendFile(
    agentFile,
    lines(
      { type: 'user', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'text', text: 'const a = 1' }] }] } },
      { type: 'assistant', uuid: 'u1', timestamp: at, message: { content: [{ type: 'thinking', thinking: 'Looks fine' }] } },
      { type: 'assistant', uuid: 'u2', timestamp: at, message: { content: [{ type: 'text', text: 'All\n\ngood' }] } }
    )
  )
  const later = (await worker.request('detail.get', { key: agent.key }))!
  assert.deepEqual(later.activity.map((a) => [a.kind, a.body, a.output, a.state]), [
    ['text', 'All\n\ngood', '', 'ok'],
    ['thinking', 'Looks fine', '', 'ok'],
    ['tool', 'file_path: a.ts', 'const a = 1', 'ok']
  ])
  const shell = (await worker.request('detail.get', { key: 's1/shell/b1' }))!
  assert.equal(shell.output, 'ready\n100%\n')
  assert.equal(await worker.request('detail.get', { key: 's1/shell/../../etc' }), null)

  await appendFile(
    transcript,
    lines({
      type: 'user',
      timestamp: at,
      message: { content: [] },
      toolUseResult: { message: 'Successfully stopped task: b1', task_id: 'b1' }
    })
  )
  const after = await worker.request('overview.get')
  assert.equal(after.tasks.find((t) => t.key === 's1/shell/b1')!.status, 'stopped')
  assert.deepEqual(worker.refusals, [])
})

test('work of a closed session is not running', async () => {
  await session(2 ** 30)
  worker = await mountWorker(main)
  const { running, tasks } = await worker.request('overview.get')
  assert.equal(running, 0)
  assert.equal(tasks.find((t) => t.kind === 'workflow')!.status, 'ended')
})

test('follows the open chat', async () => {
  await session(process.pid)
  worker = await mountWorker(main)
  const { tasks } = await worker.request('overview.get')
  assert.equal(tasks.length, 4)
  await openTab('t2')
  assert.deepEqual(await worker.request('overview.get'), { running: 0, tasks: [], hidden: 0 })
  assert.equal(await worker.request('detail.get', { key: tasks[0]!.key }), null)
  // A file in front keeps the chat used last.
  await openTab('file')
  assert.equal((await worker.request('overview.get')).tasks.length, 4)
})

test('shows its panel under the key it was installed with', async () => {
  await session(process.pid)
  const cli = join(home, 'orca')
  const plugins = [
    { pluginKey: 'local.background-inspector', status: 'disabled' },
    { pluginKey: 'acme.background-inspector', status: 'running' }
  ]
  await writeFile(
    cli,
    `#!/bin/sh\necho "$@" >> '${home}/calls'\necho '${JSON.stringify({ result: { plugins } })}'\n`
  )
  await chmod(cli, 0o755)
  process.env.ORCA_CLI_COMMAND = cli
  worker = await mountWorker(main)
  await worker.command('open')
  assert.equal(
    await readFile(join(home, 'calls'), 'utf8'),
    'plugin list --json\nplugin open acme.background-inspector --panel background\n'
  )
})

test('tails only whole new lines', async () => {
  home = await mkdtemp(join(tmpdir(), 'inspector-'))
  const path = join(home, 'log')
  const seen: string[] = []
  await writeFile(path, 'old\none\ntw')
  const tail = new LineTail(path, (l) => seen.push(l), () => seen.push('reset'), 7)
  await tail.read()
  assert.deepEqual(seen, ['one'])
  await appendFile(path, 'o é\n')
  await tail.read()
  assert.deepEqual(seen, ['one', 'two é'])
  await writeFile(path, 'n\n')
  await tail.read()
  assert.deepEqual(seen, ['one', 'two é', 'reset', 'n'])
})

test('cleans terminal output', () => {
  assert.equal(plain('a\r\nb\u001b]0;title\u0007c\r'), 'a\nbc\r')
})
