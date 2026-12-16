# MAFW

[![CI](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml/badge.svg)](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml)

**Modify Any Fucking Website.** Press **Alt+M**, describe a change and let your coding agent make it stick in your browser. Try “make every code block easier to read” or “hide the recommended posts on this site”.

MAFW saves a script and a check for each change. When a redesign breaks one, you can review a proposed fix. Open the extension to disable, edit or undo changes.

[Quick start](#quick-start) · [User guide](docs/guide.md) · [Privacy and permissions](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Quick start

Use **Linux**, **Node.js 22.12+** with npm, and a current **Chrome or Brave** browser (Chromium 138+). Open the browser at least once. Sign in to one supported command-line agent on this computer — Claude Code, Codex, OpenCode or Antigravity.

> Your agent may send page text, URLs, screenshots and prompts to its provider and use your paid quota. Try a public page first. [Read about access and storage](SECURITY.md).

### 1. Start the local companion

```sh
git clone https://github.com/olafmeneses/mafw.git
cd mafw
npm ci --omit=dev --ignore-scripts
npm start
```

Leave this terminal open. It prints the exact folder to select in the next step. No build or global install is required.

### 2. Load the extension

1. Open `chrome://extensions` or `brave://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the **extension** folder inside the repository.
3. Open MAFW’s **Details**, enable **Allow user scripts** and pin MAFW to the toolbar.

### 3. Make a change

Open [example.com](https://example.com), press **Alt+M**, choose a connected model and type **Make the heading purple**. Press Enter and keep the tab active while MAFW checks the result. Reload the page to see the change persist. Open MAFW in the toolbar and turn the change off to restore the page.

## If something goes wrong

| Symptom | Try this |
| --- | --- |
| Companion disconnected | From the repo, run `npm start`. In another terminal run `npm run mafw -- status`. |
| Browser installed after setup | Open it once, run `npm run mafw -- install-native` and reload the extension. |
| No models | Sign in to the CLI, then use **Manage models → Refresh**. Restart the companion if your PATH changed. |
| Shortcut does nothing | Try **Modify this page** from the toolbar on an ordinary website. Check `chrome://extensions/shortcuts`. Browser settings and store pages are restricted. |
| No microphone | Typing works without voice setup. [Install optional offline dictation](docs/guide.md#voice). |

## Keep it running, update or remove

Run these commands from the repository. Keep the folder in place while MAFW is installed.

- **Start at login** on Linux with systemd. Stop the foreground process with Ctrl+C, then run `npm run mafw -- install`.
- **Update** with `git pull --ff-only` and `npm ci --omit=dev --ignore-scripts`. Restart the companion with `npm start` or `systemctl --user restart mafw`, then reload MAFW in the browser.
- **Remove** the extension in your browser, stop any foreground process and run `npm run mafw -- uninstall`. This preserves your local changes in `~/.mafw` and optional voice downloads in `~/.cache/mafw`.

## Development

The [contributor guide](CONTRIBUTING.md) covers the project layout and tests. The extension includes [Inter](extension/assets/fonts/inter-OFL.txt) and [Geist Mono](extension/assets/fonts/geistmono-OFL.txt) under the SIL Open Font License.
