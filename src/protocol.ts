// The panel <-> worker contract: src/panel.tsx and src/worker.ts both read it.

/** `ended`: the session closed or moved on and no outcome was ever logged. */
export type Status = 'running' | 'done' | 'failed' | 'stopped' | 'ended'
export type Kind = 'workflow' | 'agent' | 'shell'

export type TaskRow = {
  key: string
  kind: Kind
  title: string
  status: Status
  startedAt: number
  endedAt: number | null
  /** One line on where it is now, e.g. "5/7 agents · Verify". */
  note: string
}

/** Background work of the chat open in Orca. */
export type Overview = {
  running: number
  tasks: TaskRow[]
  /** Finished tasks left out of `tasks`. */
  hidden: number
}

export type AgentRow = {
  key: string
  title: string
  phase: string
  status: Status
  tokens: number
  toolCalls: number
  /** The latest thing it did. */
  last: string
}

export type Activity = {
  id: string
  at: number
  kind: 'tool' | 'text' | 'thinking'
  name: string
  summary: string
  /** The whole message or thought, or what the tool was called with. Long ones are cut. */
  body: string
  /** What the tool answered, empty until it did. */
  output: string
  state: 'running' | 'ok' | 'error'
}

export type Detail = {
  key: string
  kind: Kind
  title: string
  status: Status
  startedAt: number
  endedAt: number | null
  facts: { label: string; value: string }[]
  /** Workflow only. */
  agents: AgentRow[]
  /** Agent only, newest first. */
  activity: Activity[]
  /** Agent prompt or shell command. */
  input: string
  /** Agent's latest message or result, or the end of the shell output. */
  output: string
}

declare module 'orca' {
  interface PluginRequests {
    'overview.get': { output: Overview }
    /** Null when the task does not belong to the open chat. */
    'detail.get': { input: { key: string }; output: Detail | null }
  }
}
