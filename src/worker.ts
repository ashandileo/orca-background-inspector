import { execFile } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import type {} from './protocol'
import { Scanner } from './scanner'
import { isObject, parse, text } from './transcripts'

const STATUS_EVERY = 5000
const PLUGIN_ID = 'background-inspector'

let timer: ReturnType<typeof setInterval> | undefined

function runOrca(...args: string[]): Promise<string> {
  const cli =
    process.env.ORCA_CLI_COMMAND ||
    (process.platform === 'darwin' ? '/Applications/Orca.app/Contents/Resources/bin/orca' : 'orca')
  return new Promise((resolve, reject) => {
    execFile(cli, args, { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)
    )
  })
}

/** The publisher half of the key depends on where the plugin was installed from: ask Orca. */
async function pluginKey(): Promise<string> {
  const answer = parse(await runOrca('plugin', 'list', '--json'))
  const plugins = isObject(answer?.result) ? answer.result.plugins : null
  const own = (Array.isArray(plugins) ? plugins.filter(isObject) : []).find(
    (p) => text(p.pluginKey).endsWith(`.${PLUGIN_ID}`) && p.status === 'running'
  )
  if (!own) throw new Error('Orca does not list this plugin as running')
  return text(own.pluginKey)
}

/** Plugins have no host call that shows their own panel, so this goes through Orca's CLI. */
async function openPanel(log: (message: string) => void): Promise<string | undefined> {
  try {
    await runOrca('plugin', 'open', await pluginKey(), '--panel', 'background')
    return undefined
  } catch (error) {
    log(`Could not show the panel: ${String(error)}`)
    return 'Open the Background tab in the right sidebar.'
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const scanner = new Scanner()
  let shown = ''
  let failure = ''

  async function updateStatus(): Promise<void> {
    try {
      const { running } = await scanner.overview()
      const label = `${running} running`
      if (label === shown) return
      await orca.host.call('statusBar.update', {
        id: 'running',
        text: label,
        tone: running > 0 ? 'accent' : 'neutral'
      })
      shown = label
      failure = ''
    } catch (error) {
      // The same failure would repeat every few seconds: log it once.
      if (String(error) !== failure) orca.log(`Status update failed: ${(failure = String(error))}`)
    }
  }

  orca.panels.handle('overview.get', () => scanner.overview())
  orca.panels.handle('detail.get', ({ key }) => scanner.detail(key))
  orca.commands.register('open', () => openPanel((message) => orca.log(message)))

  void updateStatus()
  timer = setInterval(() => void updateStatus(), STATUS_EVERY)
  timer.unref()
}

export function deactivate(): void {
  clearInterval(timer)
}
