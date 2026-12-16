# MAFW

[![CI](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml/badge.svg)](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml)

**Modify Any Fucking Website.** Press **Alt+M**, describe a change and let your coding agent make it stick in your browser. Try “make every code block easier to read” or “hide the recommended posts on this site”.

MAFW saves a script and a check for each change. When a redesign breaks one, you can review a proposed fix. Open the extension to disable, edit or undo changes.

[Quick start](#quick-start) · [User guide](docs/guide.md) · [Privacy and permissions](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Quick start

Open Chrome or Brave (Chromium **138+**) at least once. Install and sign in to a coding CLI on this computer — Claude Code, Codex, OpenCode or Antigravity. MAFW detects providers when the companion starts.

> Your agent may send page text, URLs, screenshots and prompts to its provider and use your paid quota. Try a public page first. [Read about access and storage](SECURITY.md).

### 1. Install the companion

Open the latest successful [Desktop build on main](https://github.com/olafmeneses/mafw/actions/workflows/desktop.yml?query=branch%3Amain). Sign in to GitHub, download your artifact and extract **both** the outer GitHub ZIP and the archive inside it. The download includes Node.js and the extension. You don't need Git, npm or an administrator account for this step.

| Platform | Artifact | Run inside the extracted MAFW folder | Installed extension folder |
| --- | --- | --- | --- |
| Windows x64 | MAFW-Windows-X64 | `install.cmd` | `%LOCALAPPDATA%\MAFW\extension` |
| Mac with Apple Silicon | MAFW-macOS-ARM64 | `install.command` | `~/Library/Application Support/MAFW/extension` |
| Intel Mac | MAFW-macOS-X64 | `install.command` | `~/Library/Application Support/MAFW/extension` |
| Linux x64 with systemd | MAFW-Linux-X64 | `./install.sh` | `~/.local/share/MAFW/extension` |

The installer copies MAFW into your account, registers the browser helper and starts the companion at sign-in. These builds are unsigned. If your device blocks the installer, use the source instructions below or contact your administrator. Leave system security protections enabled.

<details>
<summary>Install from source with Node.js 22.12+ and npm</summary>

Download and extract the source or clone the repository. Open a terminal in the project folder and run:

```sh
npm run setup
```

This installs production dependencies, registers the native host and starts the login service. Keep the checkout in place and use its `extension/` folder below. On Windows the source install uses the .NET Framework 4 compiler. To run in the foreground instead, use `npm ci --omit=dev --ignore-scripts` followed by `npm start` and keep the terminal open.

</details>

### 2. Load the extension

1. Open `chrome://extensions` or `brave://extensions` and enable **Developer mode**. Keep it enabled for this unpacked extension.
2. Click **Load unpacked** and select the installed **extension** folder from the table. On macOS press **⌘⇧G** in the file chooser to paste the path.
3. Open MAFW’s **Details**, enable **Allow user scripts** and pin MAFW to the toolbar. This separate switch lets Chrome run the website changes you request. [How user scripts work](docs/user-scripts.md).

### 3. Make a change

Open [example.com](https://example.com), press **Alt+M**, choose a connected model and type **Make the heading purple**. Press Enter and keep the tab active while MAFW checks the result. Reload the page to see the change persist. Open MAFW in the toolbar and turn the change off to restore the page.

## If something goes wrong

| Symptom | Try this |
| --- | --- |
| Companion disconnected | Run the **status** script from the download. Rerun the installer if needed. From source use `npm run mafw -- status`. |
| Browser installed after setup | Open it once, rerun the installer and reload MAFW. |
| No models | Sign in to the CLI, then use **Manage models → Refresh**. Restart the companion if your PATH changed. |
| Shortcut does nothing | Try **Modify this page** from the toolbar on an ordinary website. Check `chrome://extensions/shortcuts`. Browser settings and store pages are restricted. |
| No microphone | Typing works without voice setup. [Install optional offline dictation](docs/guide.md#voice). |

## Keep it running, update or remove

- **Update** by running the new download's installer and reloading MAFW on the extensions page. From source, stop the old copy, update the checkout and run `npm run setup`.
- **Remove** MAFW from your browser, then run the **uninstall** script beside the installer. From source use `npm run mafw -- uninstall`. This stops the login service and removes browser registration. You can then remove the installed MAFW program folder. Your saved changes in `~/.mafw` and optional voice downloads in `~/.cache/mafw` are preserved.

## Development

MAFW is [MIT licensed](LICENSE). The [contributor guide](CONTRIBUTING.md) covers the project layout and tests. The extension includes [Inter](extension/assets/fonts/inter-OFL.txt) and [Geist Mono](extension/assets/fonts/geistmono-OFL.txt) under the SIL Open Font License.
