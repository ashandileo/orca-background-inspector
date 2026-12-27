// Which chat is open in Orca. Plugins have no host call for this, so it is read from the state
// Orca saves on disk. That format is internal to Orca: a mismatch throws instead of guessing.
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isObject, number, parse, text, type Json } from './transcripts'

export function orcaData(): string {
  const home = homedir()
  if (process.env.ORCA_USER_DATA_PATH) return process.env.ORCA_USER_DATA_PATH
  if (process.platform === 'darwin') return join(home, 'Library/Application Support/orca')
  if (process.platform === 'win32')
    return join(process.env.APPDATA || join(home, 'AppData/Roaming'), 'orca')
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'orca')
}

function query<T>(path: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 500 })
  try {
    return run(db)
  } finally {
    db.close()
  }
}

/** Orca's ID for the open chat, or for the chat last used in this workspace when another kind of
 *  tab is in front. */
function openChat(db: DatabaseSync): string | null {
  const statement = db.prepare(
    "SELECT payload FROM profile_state_document_parts WHERE domain = 'workspaceSession' AND part_key = ?"
  )
  const part = (...key: string[]): unknown => {
    const row = statement.get(JSON.stringify(key))
    return row ? JSON.parse(text(row.payload)) : null
  }
  const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : [])

  const workspace = text(part('activeWorkspaceKey')).replace(/^worktree:/, '')
  if (!workspace) return null
  const group = part('activeGroupIdByWorktree', workspace)
  const activeTab = objects(part('tabGroups', workspace)).find((g) => g.id === group)?.activeTabId
  const chats = objects(part('unifiedTabs', workspace))
    .filter((tab) => tab.contentType === 'agent-session')
    .sort((a, b) => number(b.lastFocusedAt) - number(a.lastFocusedAt))
  return text((chats.find((tab) => tab.id === activeTab) ?? chats[0])?.entityId) || null
}

/** Claude's session IDs for the open chat, newest first: `/clear` starts a new one. Empty when no
 *  Claude chat is open. */
export async function openClaudeSessions(data = orcaData()): Promise<string[]> {
  const index = parse(await readFile(join(data, 'orca-profile-index.json'), 'utf8'))
  const profile = text(index?.activeProfileId)
  if (!/^[\w-]+$/.test(profile)) throw new Error('Orca has no active profile')
  const chat = query(join(data, 'profiles', profile, 'profile-state.db'), openChat)
  if (!chat) return []
  const record = query(join(data, 'agent-session-domain.db'), (db) =>
    db.prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?').get(chat)
  )
  const chain = parse(text(record?.record_json))?.providerHandleChain
  if (!Array.isArray(chain)) return []
  const ids = chain
    .map((link) => (isObject(link) && isObject(link.handle) ? link.handle : {}) as Json)
    .filter((handle) => handle.provider === 'claude')
    .map((handle) => text(handle.sessionId))
  return [...new Set(ids.filter(Boolean).reverse())]
}
