import {
  atom,
  Badge,
  Button,
  Callout,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  KeyValue,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  type IconName,
  type PanelContext,
  type Tone
} from 'orca'
import type { Activity, AgentRow, Detail, Kind, Overview, Status, TaskRow } from './protocol'

const REFRESH = 2000

const overview = atom<Overview | null>(null)
const detail = atom<Detail | null>(null)
/** Keys of the opened task and, inside a workflow, the opened agent. */
const route = atom<string[]>([])
const problem = atom('')
const showFinished = atom('showFinished', true, { persist: 'plugin' })

const LABEL: Record<Status, string> = {
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  ended: 'No result'
}
const TONE: Record<Status, Tone> = {
  running: 'accent',
  done: 'success',
  failed: 'danger',
  stopped: 'warning',
  ended: 'neutral'
}
const ICON: Record<Kind, IconName> = { workflow: 'layers', agent: 'agent', shell: 'terminal' }

let busy = false
let last = ''

async function refresh(): Promise<void> {
  if (busy) return
  busy = true
  const key = read(route).at(-1)
  try {
    const answer = key
      ? await plugin.request('detail.get', { key })
      : await plugin.request('overview.get')
    set(problem, '')
    if (key !== read(route).at(-1)) return
    // Redraw only when something changed.
    const text = JSON.stringify([key, answer])
    if (text === last) return
    last = text
    if (!key) set(overview, answer as Overview)
    else if (answer) set(detail, answer as Detail)
    else {
      // The person switched to another chat: drop the old chat's list and show the new one's.
      set(overview, null)
      go([])
    }
  } catch (error) {
    set(problem, error instanceof Error ? error.message : String(error))
  } finally {
    busy = false
    if (key !== read(route).at(-1)) void refresh()
  }
}

function go(keys: string[]): void {
  set(route, keys)
  set(detail, null)
  set(problem, '')
  last = ''
  void refresh()
}

export function setup(ctx: PanelContext): () => void {
  // Unkeyed atoms start over with each run, so what was last drawn must too.
  last = ''
  void refresh()
  const timer = setInterval(() => {
    if (read(ctx.visible)) void refresh()
  }, REFRESH)
  return () => clearInterval(timer)
}

function duration(from: number, to: number): string {
  const seconds = Math.max(0, Math.round((to - from) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/** Orca's own spinner while it runs, a badge once it ended. */
function State({ status }: { status: Status }) {
  if (status === 'running') return <Spinner label={LABEL.running} />
  return <Badge tone={TONE[status]}>{LABEL[status]}</Badge>
}

function Timing({ task }: { task: { status: Status; startedAt: number; endedAt: number | null } }) {
  if (task.status === 'running')
    return (
      <Text muted size="xs">
        for <RelativeTime at={task.startedAt} format="duration" />
      </Text>
    )
  return (
    <Text muted size="xs">
      {task.endedAt ? `took ${duration(task.startedAt, task.endedAt)} · ` : ''}
      <RelativeTime at={task.endedAt ?? task.startedAt} format="short" />
    </Text>
  )
}

function Task({ task }: { task: TaskRow }) {
  return (
    <ListItem
      title={task.title}
      description={task.note || undefined}
      icon={ICON[task.kind]}
      onPress={() => go([task.key])}
    >
      <Row gap="xs">
        <State status={task.status} />
        <Timing task={task} />
      </Row>
    </ListItem>
  )
}

function Home() {
  const data = read(overview)
  const finished = read(showFinished)
  if (!data) return read(problem) ? null : <Spinner label="Reading this chat's background work" />
  const tasks = finished ? data.tasks : data.tasks.filter((t) => t.status === 'running')
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Background work</Heading>
        <Badge tone={data.running > 0 ? 'accent' : 'neutral'}>{data.running} running</Badge>
      </Row>
      <Switch
        label="Show finished"
        checked={finished}
        onChange={(checked) => set(showFinished, checked)}
      />
      {tasks.length === 0 ? (
        <EmptyState
          icon="activity"
          title={finished ? 'No background work in this chat' : 'Nothing running in this chat'}
          description="Workflows, subagents and background commands from the open Claude chat show up here."
        />
      ) : (
        <List label="Background work">
          {tasks.map((task) => (
            <Task key={task.key} task={task} />
          ))}
        </List>
      )}
      {finished && data.hidden > 0 ? (
        <Text muted size="xs">
          {data.hidden} older not shown
        </Text>
      ) : null}
    </Stack>
  )
}

function Agents({ agents }: { agents: AgentRow[] }) {
  const phases = [...new Set(agents.map((agent) => agent.phase))]
  return (
    <Stack gap="md">
      {phases.map((phase) => (
        <Stack key={phase} gap="xs">
          <Heading level={3}>{phase || 'Agents'}</Heading>
          <List label={phase || 'Agents'}>
            {agents
              .filter((agent) => agent.phase === phase)
              .map((agent) => (
                <ListItem
                  key={agent.key}
                  title={agent.title}
                  description={agent.last || undefined}
                  icon="agent"
                  onPress={() => go([...read(route), agent.key])}
                >
                  <Row gap="xs">
                    <State status={agent.status} />
                    <Text muted size="xs">
                      {Math.round(agent.tokens / 1000)}k tokens · {agent.toolCalls} tools
                    </Text>
                  </Row>
                </ListItem>
              ))}
          </List>
        </Stack>
      ))}
    </Stack>
  )
}

function Step({ item }: { item: Activity }) {
  return (
    <ListItem title={item.name} description={item.summary || undefined} icon={item.kind === 'tool' ? 'wrench' : 'bot'}>
      <Row gap="xs">
        {item.state === 'running' ? <State status="running" /> : null}
        {item.state === 'error' ? <Badge tone="danger">Error</Badge> : null}
        <Text muted size="xs">
          <RelativeTime at={item.at} format="short" />
        </Text>
      </Row>
    </ListItem>
  )
}

function Output({ data }: { data: Detail }) {
  if (data.kind === 'shell')
    return <CodeView label="Output" code={data.output || '(no output yet)'} wrap maxHeight="lg" />
  if (!data.output) return null
  const isJson = /^\s*[[{]/.test(data.output)
  return (
    <Collapsible title={data.status === 'running' ? 'Latest message' : 'Result'} defaultOpen>
      {isJson ? (
        <CodeView label="Result" code={data.output} language="json" wrap maxHeight="lg" />
      ) : (
        <Markdown content={data.output} />
      )}
    </Collapsible>
  )
}

function Opened() {
  const data = read(detail)
  return (
    <Stack gap="md">
      <Row>
        <Button variant="ghost" size="sm" onPress={() => go(read(route).slice(0, -1))}>
          ← Back
        </Button>
      </Row>
      {!data ? (
        read(problem) ? null : <Spinner label="Reading details" />
      ) : (
        <Stack gap="md">
          <Stack gap="xs">
            <Heading level={2}>{data.title}</Heading>
            <Row gap="xs">
              <State status={data.status} />
              <Timing task={data} />
            </Row>
          </Stack>
          <KeyValue items={data.facts} />
          {data.kind === 'workflow' ? <Agents agents={data.agents} /> : null}
          {data.input ? (
            <Collapsible key={`input:${data.key}`} title={data.kind === 'shell' ? 'Command' : 'Prompt'}>
              <CodeView
                label={data.kind === 'shell' ? 'Command' : 'Prompt'}
                code={data.input}
                language={data.kind === 'shell' ? 'shellscript' : undefined}
                wrap
                maxHeight="md"
              />
            </Collapsible>
          ) : null}
          <Output key={`output:${data.key}`} data={data} />
          {data.activity.length > 0 ? (
            <Stack gap="xs">
              <Heading level={3}>Activity</Heading>
              <List label="Activity">
                {data.activity.map((item) => (
                  <Step key={item.id} item={item} />
                ))}
              </List>
            </Stack>
          ) : null}
        </Stack>
      )}
    </Stack>
  )
}

export default function Panel() {
  const error = read(problem)
  return (
    <Stack gap="md">
      {error ? (
        <Callout tone="danger" title="Could not read background work">
          <Text size="sm">{error}</Text>
        </Callout>
      ) : null}
      {read(route).length > 0 ? <Opened /> : <Home />}
    </Stack>
  )
}
