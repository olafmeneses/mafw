# MAFW

Press **Alt+M** to tell your coding agent how to change a website. MAFW saves the change in your browser and checks that it still works when you come back.

[**Download MAFW**](https://github.com/olafmeneses/mafw/releases/latest) · [Quick start](#quick-start) · [User guide](docs/guide.md) · [Privacy](SECURITY.md)

## Give this to your coding agent

```text
Install https://github.com/olafmeneses/mafw on this computer.
Follow the README’s agent setup steps. Check for an existing install first.
Verify the companion, then give me the exact extension folder to load
and walk me through the browser permissions. Leave sign-in and clicks to me.
```

<details>
<summary>Agent setup steps</summary>

1. **Check the machine.** Identify the OS and CPU architecture, Chrome or Brave 138+, and installed coding CLIs. Check the installed folder in the table below and any existing MAFW service. If the companion already works and the user didn't request an update, reuse it. Keep the user's changes and configuration intact.
2. **Choose one install path.** Download the matching installer from [Releases](https://github.com/olafmeneses/mafw/releases/latest). With authenticated GitHub CLI access, use `gh release download --repo olafmeneses/mafw --pattern ASSET --dir DESTINATION`, replacing `ASSET` with its exact filename. Use the platform instructions below. If no release is published or the device blocks unsigned installers, use the source instructions in a permanent checkout with Node.js 22.12+ and npm. Leave authentication and permissions to the user.
3. **Verify locally.** Run the **status** script in the installed MAFW program folder or `npm run mafw -- status` from source. A disconnected browser is expected before the user loads the extension. When verifying an upgrade, compare the running companion's build ID with the display version on MAFW's extension Details page after reload. Never print tokens, prompts or browser data.
4. **Hand off the browser steps.** Give the user the absolute path to the installed `extension` folder, or the checkout's `extension` folder for a source install. Guide them through [Load the extension](#2-load-the-extension). After they finish, rerun status and confirm **Browser extension connected**. If the user needs to sign in, name the CLI and let them authenticate.
5. **Leave the first prompt to the user.** Suggest [the example.com test](#3-make-a-change). A live request can share page content with the provider and spend quota.

</details>

## Quick start

### 1. Download and run setup

Open **Chrome or Brave (138+)** once before installing. Then choose one installer. Node.js and the extension are included, and you don't need Git, npm, or an administrator account. For this private repo, sign in to GitHub with an account that has access.

| Download | Run it | Installed extension folder |
| --- | --- | --- |
| [Windows x64](https://github.com/olafmeneses/mafw/releases/latest/download/MAFW-Windows-X64-Setup.exe) | Double-click **MAFW-Windows-X64-Setup.exe**. | `%LOCALAPPDATA%\MAFW\extension` |
| [Mac with Apple Silicon](https://github.com/olafmeneses/mafw/releases/latest/download/MAFW-macOS-ARM64-Setup.dmg) | Open the disk image, then double-click **Install MAFW**. | `~/Library/Application Support/MAFW/extension` |
| [Intel Mac](https://github.com/olafmeneses/mafw/releases/latest/download/MAFW-macOS-X64-Setup.dmg) | Open the disk image, then double-click **Install MAFW**. | `~/Library/Application Support/MAFW/extension` |
| [Linux x64 with systemd](https://github.com/olafmeneses/mafw/releases/latest/download/MAFW-Linux-X64-Setup.run) | In a terminal, run `sh ~/Downloads/MAFW-Linux-X64-Setup.run` (adjust the path if you saved it elsewhere). | `~/.local/share/MAFW/extension` |

Setup installs the companion for your account and starts it at sign-in. There are no archives to extract. The installers are unsigned; macOS or Windows may block them. Use source setup if your device blocks the installer or if the first [release](https://github.com/olafmeneses/mafw/releases) has not been published yet. Leave your device's security protections enabled.

<details>
<summary>Install from source with Node.js 22.12+ and npm</summary>

Download and extract the source or clone the repository. Open a terminal in the project folder and run:

```sh
npm run setup
```

This installs production dependencies, registers the native host and starts the login service. Keep the checkout in place and use its `extension/` folder below. On Windows the source install uses the .NET Framework 4 compiler. To run in the foreground instead, use `npm ci --omit=dev --ignore-scripts` followed by `npm start` and keep the terminal open.

</details>

### 2. Load the extension

Setup shows the exact installed path and saves a **Finish setup.html** guide in the MAFW program folder. Load the extension once in **one browser profile**; that profile gets access to the saved changes and job history. If MAFW is already loaded, disable it in other profiles and click **Reload** in your chosen profile rather than adding it again. Connect once before using saved changes offline again.

1. Open `chrome://extensions` or `brave://extensions` and enable **Developer mode**. Keep it enabled for this unpacked extension.
2. Click **Load unpacked** and select the installed **extension** folder from the table. On macOS press **⌘⇧G** in the file chooser to paste the path.
3. Open MAFW’s **Details**, enable **Allow user scripts** and pin MAFW to the toolbar. This separate switch lets Chrome run the website changes you request. [How user scripts work](docs/user-scripts.md).

### 3. Make a change

Sign in to a supported coding CLI on this computer (Claude Code, Codex, OpenCode, or Antigravity). Your chosen provider can receive page context and use quota, so start with a public page. Open [example.com](https://example.com), press **Alt+M**, choose a connected model and type **Make the heading purple**. Press Enter and keep the tab active while MAFW checks the result. Reload the page to see the change persist. Open MAFW in the toolbar and turn the change off to restore the page.

## If something goes wrong

| Symptom | Try this |
| --- | --- |
| Companion disconnected | Run the **status** script in the installed MAFW program folder. Rerun the installer if needed. From source use `npm run mafw -- status`. |
| Paired with another browser profile | Use the original profile or [switch profiles](#switch-browser-profiles). Removing and reinstalling the extension creates a new profile ID. |
| Browser installed after setup | Open it once, rerun the installer and reload MAFW. |
| No models | Sign in to the CLI, then use **Manage models → Refresh**. Restart the companion if your PATH changed. |
| Shortcut does nothing | Try **Modify this page** from the toolbar on an ordinary website. Check `chrome://extensions/shortcuts`. Browser settings and store pages are restricted. |
| No microphone | Typing works without voice setup. [Install optional offline dictation](docs/guide.md#voice). |

## Keep it running, update or remove

- **Update** by running the latest [release installer](https://github.com/olafmeneses/mafw/releases/latest) and reloading MAFW on the extensions page. The build ID in **status** should match the one in the extension's display version. From source, stop the old copy, update the checkout and run `npm run setup`.
- **Remove** MAFW from your browser, then run the **uninstall** script in the installed MAFW program folder (one level above `extension`). From source use `npm run mafw -- uninstall`. This stops the login service and removes browser registration. You can then remove the installed MAFW program folder. Your saved changes in `~/.mafw` and optional voice downloads in `~/.cache/mafw` are preserved.

### Switch browser profiles

This transfers access to **all** saved changes and job history, not a clean copy.

1. Remove MAFW from the old profile and disable it in all others. Reload affected tabs. Stopping the companion alone does not stop cached scripts from running offline.
2. Stop the companion (use the uninstall script above for a login service, or Ctrl+C in the foreground). Rename only `~/.mafw/browser-profile` to `browser-profile.bak` (`%USERPROFILE%\.mafw` on Windows, or your custom `MAFW_HOME`). Leave the rest of the folder intact.
3. Restart the companion or rerun the installer. Load or re-enable MAFW only in the desired profile. The first successful connection pairs it again.

## Development

[![CI](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml/badge.svg)](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml)

MAFW is [MIT licensed](LICENSE). The [contributor guide](CONTRIBUTING.md) covers the project layout and tests. The extension includes [Inter](extension/assets/fonts/inter-OFL.txt) and [Geist Mono](extension/assets/fonts/geistmono-OFL.txt) under the SIL Open Font License.
