import { defineCheck } from 'orca/testing'
import { agentDetail, overview, shellDetail, workflowDetail } from './fixtures'

const details = { [workflowDetail.key]: workflowDetail, [agentDetail.key]: agentDetail, [shellDetail.key]: shellDetail }

export default defineCheck({
  empty: { requests: { 'overview.get': () => ({ running: 0, tasks: [], hidden: 0 }) } },
  busy: {
    requests: {
      'overview.get': () => overview,
      'detail.get': ({ key }: { key: string }) => details[key] ?? null
    }
  }
})
