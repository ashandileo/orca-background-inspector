import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { agentDetail, overview, shellDetail, workflowDetail } from './fixtures'
import * as panel from './panel'

// The panel refreshes on a timer: a test that leaves it mounted never exits.
let view: TestPanel | undefined
afterEach(() => view?.unmount())

const details = [workflowDetail, agentDetail, shellDetail]
const host = () =>
  mockHost({
    requests: {
      'overview.get': () => overview,
      'detail.get': ({ key }: { key: string }) => details.find((d) => d.key === key) ?? null
    }
  })

test('opens a workflow, then one of its agents, and goes back', async () => {
  view = await mount(panel, { host: host() })
  await view.press({ text: /Study the routine library/, type: 'ListItem' })
  assert.ok(view.find({ text: 'Research' }))
  await view.press({ text: /verify:repo/, type: 'ListItem' })
  assert.ok(view.find({ text: /Run the unit tests/ }))
  await view.press({ text: /Back/, type: 'Button' })
  assert.ok(view.find({ text: 'Research' }))
  await view.press({ text: /Back/, type: 'Button' })
  assert.ok(view.find({ text: 'Background work' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('follows a running agent step by step', async () => {
  const [call, ...older] = agentDetail.activity
  let answer = agentDetail
  view = await mount(panel, {
    host: mockHost({ requests: { 'overview.get': () => overview, 'detail.get': ({ key }: { key: string }) => (key === workflowDetail.key ? workflowDetail : answer) } })
  })
  await view.press({ text: /Study the routine library/, type: 'ListItem' })
  await view.press({ text: /verify:repo/, type: 'ListItem' })
  assert.ok(view.find({ text: /Start from the entry point/ }))
  // Only the call in progress is unfolded.
  assert.equal(view.findAll({ type: 'CodeView', label: 'Input' }).length, 1)
  assert.equal(view.findAll({ type: 'CodeView', label: 'Output' }).length, 0)
  answer = { ...agentDetail, activity: [{ ...call!, state: 'ok', output: '9 passed' }, ...older] }
  await new Promise((resolve) => setTimeout(resolve, 1300))
  await view.setVisible(true)
  assert.equal(view.findAll({ type: 'CodeView', label: 'Output' }).length, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('hides finished work', async () => {
  view = await mount(panel, { host: host() })
  assert.ok(view.find({ text: /Start the dev server/, type: 'ListItem' }))
  assert.equal(view.findAll({ type: 'Spinner' }).length, 1)
  await view.toggle({ label: 'Show finished' })
  assert.equal(view.find({ text: /Start the dev server/, type: 'ListItem' }), null)
  assert.ok(view.find({ text: /Study the routine library/, type: 'ListItem' }))
})

test('leaves a task when another chat is opened', async () => {
  let switched = false
  view = await mount(panel, {
    host: mockHost({
      requests: {
        'overview.get': () => (switched ? { running: 0, tasks: [], hidden: 0 } : overview),
        'detail.get': () => (switched ? null : workflowDetail)
      }
    })
  })
  await view.press({ text: /Study the routine library/, type: 'ListItem' })
  switched = true
  await new Promise((resolve) => setTimeout(resolve, 2300))
  // Waits for the redraw, which a plain sleep does not.
  await view.setVisible(true)
  assert.ok(view.find({ type: 'EmptyState' }))
})
