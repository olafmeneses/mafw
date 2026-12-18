# MAFW user guide

[Install](../README.md#quick-start) · [Voice](#voice) · [Models](#configure) · [How it works](#how-it-works)

## Use

| | |
|---|---|
| `Alt+M` or **Modify this page** | open the composer and start typing |
| Click / Ctrl or ⌘ + click | replace / add a target. Click its chip to detach |
| `↑` `↓` | parent / child when picking, previous prompts from an empty input |
| `Enter` / `Shift+Enter` | send / new line |
| Mic or hold `Ctrl+Space` | dictate into the prompt, then edit before sending |
| `Esc` | clear targets, close, or cancel the focused job |

Paste a screenshot or copied file into the prompt, drop files onto the composer, or click
the paperclip. Add up to eight files per request (8 MiB total). Click a thumbnail or filename
to preview it, or use its × to remove it. Shift+Tab from the prompt reaches the attachments.
When you send the prompt, MAFW stores the files in the local job directory. Your agent may
share their contents with its provider. Supported formats depend on the agent.

After three selected elements, open the count to see the list. Remove individual items or clear all.
Click the arrow on a selection to choose its parent. Drag the composer by its top edge.
Drop it against the edge of the screen to put your draft aside. Pull the ball back
toward the center to keep typing. A running job docks after a minute. MAFW remembers
the edge and position per site.
Hover for the full step and controls. Click to open a result, view the checked screenshot
with the eye button, type a follow-up or undo the last turn.

The popup puts this site's changes and pending fixes first. Use `/` to search across sites
and **⋯** for Edit, on/off, repair mode, History and Delete. Click a title to see
the prompts, check status, costs and versions. Restore makes a new version, so you
can always go back. Repairs use the model that created or last edited the change in
MAFW. Open **History → Repair model** to see it or choose a different one. Old changes
and changes created through MCP need a repair model chosen there first. If that model
becomes unavailable, repair pauses rather than switching to the global default.

**Off** is the default. On upgrade, older Ask settings pause until you opt in again. Existing Auto choices stay active. An explicit `defaultRepair` in your configuration overrides the default for new changes.

**Auto** applies passing repairs. **Ask** drafts and checks a fix first, then waits for
approval to apply it. Both can send page context to the selected model and use quota
while drafting. **Off** only reports failures unless you choose **Repair now**.
Styles update in place.
Changes that run JavaScript can reload affected tabs when switched off or reverted.

## Voice

Install [uv](https://docs.astral.sh/uv/) and curl. If you used MAFW Setup, run the **setup-voice** script in the installed MAFW program folder (one level above `extension`) once while online. From a source checkout use the command below.

```sh
npm run mafw -- setup-voice
```

The default (`auto`) uses Parakeet v3 int8 on CPU, even on NVIDIA machines.
It takes about 770 MiB and uses no VRAM. Setup verifies model files with SHA-256.
If interrupted, rerun the command to resume.

Click the mic or hold Ctrl+Space to dictate. Click again or release to insert the text.
Esc cancels. The companion records up to one minute from the default microphone. Allow microphone access in system privacy settings. Windows and macOS use the Python sounddevice package. Linux uses `pw-record`, `parec` or FFmpeg with PulseAudio. Audio stays in memory on your computer.
Only the text you send goes into the job. The worker exits after 90 idle seconds.

For Whisper on NVIDIA under Linux, run
`npm run mafw -- setup-voice --accurate` (Whisper large-v3, ~5.4 GiB disk and ~4.3 GiB VRAM).
It needs 5 GiB free to start on GPU. If CUDA fails, the same recording retries on CPU.
Run `npm run mafw -- setup-voice` to switch back. Changes apply on the next dictation.

Advanced options in `~/.mafw/config.json` include `voice.engine` (`auto`, `whisper`,
`parakeet` or `parakeet-int8`), `voice.device` (`auto`, `cpu` or `cuda`) and a local
`voice.model` path. `npm run mafw -- setup-voice <engine>` selects that engine with CUDA when
supported. Legacy `MAFW_WHISPER_PYTHON` and `MAFW_WHISPER_MODEL` still work.

## Configure

MAFW detects signed-in providers at startup and every five minutes. Pick a model in
the silver menu. Collapse providers by name, drag the effort slider or use ← and →.
The bolt switches Fast on or off where available. MAFW remembers these per host.
Claude Code supplies aliases from its help and, when available, the local T3 model manifest.
Codex supplies its cached model list and Antigravity
supplies `agy models`. For OpenCode, run `opencode auth login` first. Models come
from `opencode models --pure --verbose`. Visual changes need an image-capable model. Open **Manage models…** in that menu or use the sliders in the popup.
Select a provider to see its CLI path, sign-in state, source and setup command. Refresh after
signing in. Use **Show** to shorten the list, **Default** for new sites, or **Add model** to
supply an exact ID your CLI accepts. Custom IDs are passed to the CLI without a test run.
Older model lists migrate automatically and no longer turn off discovery.

Optional defaults in `~/.mafw/config.json`

```json
{ "agent": "claude",
  "agents": { "claude": { "model": "sonnet", "effort": "low" }, "codex": { "model": null } },
  "defaultRepair": "off" }
```

**Other agents** in Models lists additional CLIs and what still needs verification.
Custom command adapters in the config run with your own permissions. Only configure ones you trust.

For an optional global command, run `npm link` from the repository. Then add the MCP server with `claude mcp add mafw -- mafw mcp`.

## How it works

The extension registers each change as a `chrome.userScripts` script, plus a check that runs on every
visit and reports pass or fail. The companion (`127.0.0.1:47771`) stores changes, runs agent jobs and
gives the agent a few commands to see and touch the live tab (`mafw page query|html|eval|screenshot`,
`mafw preview --visual`, `mafw done`). The last preview must pass and capture the latest draft.
Keep the tab active for capture. Repairs use a separate unfocused window that closes after review
is ready. Only a change with a written `nonvisualReason` in its draft can skip the screenshot.
An agent job can narrow its URL scope, but it cannot widen it. Preview checks one matching page,
not every page where the change runs. JavaScript drafts use `document_idle` because preview cannot
verify earlier injection. Already-saved early scripts still run, and CSS-only changes can paint at
`document_start`. A standalone MCP preview restores the page once it finishes. After saving a new
change through MCP, reload the page to see it.

Claude Code can run `mafw` and write its draft. Codex uses a sandbox with localhost access.
Antigravity and OpenCode return structured drafts and review their previews on a second turn.
See [security and privacy](../SECURITY.md) for permissions and limitations.
