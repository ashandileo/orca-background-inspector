# Background Inspector

An Orca plugin that shows what Claude Code is doing in the background: workflows with every phase
and agent, subagents, and background shell commands with their output.

- **Background panel** (right sidebar): work of the chat that is open in Orca, and only that one.
  With a file or terminal in front it keeps the chat used last in that workspace. Open a workflow
  to see its agents, and an agent to follow it live: its messages, thinking and tool calls with
  their input and output, newest first. An opened task refreshes every second, the list every 2.
- **Status bar:** how many tasks of the open chat are running. Press it to show the panel.

It cannot stop or change a task.

## Install

```sh
orca plugin install ashandileo/orca-background-inspector
```

Orca lists the access the plugin needs and prints the command that approves it. Then open the
**Background** tab in the right sidebar, or press the count in the status bar.

Needs Orca 1.4.318 or newer. Tested on macOS only.

## Access and privacy

The plugin runs its own Node.js process with your user account's access, because Orca has no API
for this data. It opens the files listed below read-only, which include your prompts, commands and
their output, and shows them in the panel. It makes no network requests, collects nothing and
never changes those files. The only program it starts is Orca's own `orca` command, to show the panel.

## Where the data comes from

The open chat comes from Orca's saved state (`profiles/<id>/profile-state.db` and
`agent-session-domain.db`, opened read-only). The rest comes from Claude Code:

| Data | File, under each Claude config folder |
| --- | --- |
| Open sessions | `sessions/<pid>.json` |
| Launches and outcomes | `projects/<project>/<session>.jsonl` |
| Subagents | `projects/<project>/<session>/subagents/` |
| Workflow agents | `.../subagents/workflows/<run>/journal.jsonl` |
| Finished workflows | `projects/<project>/<session>/workflows/<run>.json` |

Shell output is read from the file Claude Code recorded for that command, in the system's temporary
folder.

These files are internal to Orca and Claude Code, so an update can change them. The parsers are in
`src/open-chat.ts`, `src/transcripts.ts` and `src/scanner.ts`.

## Limits

- Claude Code on this machine only: no Codex, SSH or cloud sessions.
- Claude running in a terminal tab is not followed, only Orca chats.
- The last 32 MB of a transcript, and the 50 newest finished tasks.
- Steps appear once Claude Code logs them: whole messages, not word by word. A subagent's command
  shows its output when it ends. Long texts are cut, and only the newest 60 steps are kept.
- `Monitor` tasks and shell commands started by a subagent are not listed.
- Tokens are the size of an agent's latest turn, close to Claude Code's own count.
- "No result" means the session closed before an outcome was logged.

## Develop

```sh
orca plugin dev load .     # run it from this folder; prints the command that approves it
npm install
npm run typecheck
npm test
orca plugin check .
```

## License

[MIT](LICENSE)
