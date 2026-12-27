// Sample answers for the panel's tests and `orca plugin check`.
import type { Detail, Overview } from './protocol'

const start = Date.now() - 5 * 60_000
const none = { facts: [], agents: [], activity: [], input: '', output: '', endedAt: null }

export const workflowDetail: Detail = {
  ...none,
  key: 's1/workflow/wf_1',
  kind: 'workflow',
  title: 'Study the routine library',
  status: 'running',
  startedAt: start,
  facts: [
    { label: 'Agents done', value: '1/2' },
    { label: 'Tokens', value: '180.0k' }
  ],
  agents: [
    {
      key: 's1/workflow/wf_1/a1',
      title: 'research:programs',
      phase: 'Research',
      status: 'done',
      tokens: 120_000,
      toolCalls: 24,
      last: 'StructuredOutput'
    },
    {
      key: 's1/workflow/wf_1/a2',
      title: 'verify:repo',
      phase: 'Verify',
      status: 'running',
      tokens: 60_000,
      toolCalls: 9,
      last: 'Bash: Run the unit tests'
    }
  ]
}

export const agentDetail: Detail = {
  ...none,
  key: 's1/workflow/wf_1/a2',
  kind: 'agent',
  title: 'verify:repo',
  status: 'running',
  startedAt: start,
  facts: [{ label: 'Model', value: 'claude-opus' }],
  activity: [
    { id: 't2', at: start + 9000, kind: 'tool', name: 'Bash', summary: 'Run the unit tests', body: 'npm test', output: '', state: 'running' },
    { id: 'm1', at: start + 7000, kind: 'text', name: 'Message', summary: 'Reading the code first.', body: 'Reading the **code** first.', output: '', state: 'ok' },
    { id: 't1', at: start + 4000, kind: 'tool', name: 'Read', summary: 'src/app.ts', body: 'file_path: src/app.ts', output: 'File does not exist.', state: 'error' },
    { id: 'h1', at: start + 2000, kind: 'thinking', name: 'Thinking', summary: 'Start from the entry point.', body: 'Start from the entry point.', output: '', state: 'ok' }
  ],
  input: 'Check each claim against the code.',
  output: 'Reading the code first.'
}

export const shellDetail: Detail = {
  ...none,
  key: 's1/shell/b1',
  kind: 'shell',
  title: 'Start the dev server',
  status: 'failed',
  startedAt: start,
  endedAt: start + 60_000,
  facts: [{ label: 'Output file', value: '/tmp/b1.output' }],
  input: 'npm run dev',
  output: 'port 3000 is in use'
}

const row = ({ key, kind, title, status, startedAt, endedAt }: Detail, note: string) => ({
  key,
  kind,
  title,
  status,
  startedAt,
  endedAt,
  note
})

export const overview: Overview = {
  running: 1,
  hidden: 3,
  tasks: [row(workflowDetail, '1/2 agents done · Verify · 180.0k tokens'), row(shellDetail, '')]
}
