![MAFW — Modify Any F*cking Website](docs/banner.png)

Press **Alt+M** to tell your coding agent how to change a website. MAFW saves the change in your browser and checks that it still works when you come back.

## Install with your agent

Paste this into your coding agent on the computer where you use Chrome or Brave.

```text
Install https://github.com/olafmeneses/mafw on this computer.
Follow the README’s agent setup steps. Check for an existing install first.
Open guided setup if available and verify the companion and extension.
Leave sign-in, browser permissions and the first website change to me.
```

[Manual setup](#quick-start) · [User guide](docs/guide.md) · [Privacy](SECURITY.md)

<details>
<summary>Agent setup steps</summary>

1. **Check the machine.** Identify the OS and CPU architecture, Chrome or Brave 138+, and installed coding CLIs. Check the installed folder in the table below and any existing MAFW service. If the companion already works and the user didn't request an update, reuse it. Keep the user's changes and configuration intact.
2. **Choose one install path.** For guided setup, use the [source instructions](#1-download-and-run-setup) in a permanent checkout with Node.js 22.12+ and npm. If those tools are unavailable, download the matching installer from [Releases](https://github.com/olafmeneses/mafw/releases/tag/v0.3.0). With authenticated GitHub CLI access, use `gh release download v0.3.0 --repo olafmeneses/mafw --pattern ASSET --dir DESTINATION`, replacing `ASSET` with its exact filename. Use the platform instructions below. If the device blocks unsigned installers, use the source instructions. Leave authentication and permissions to the user.
3. **Verify locally.** Run the **status** script in the installed MAFW program folder or `npm run mafw -- status` from source. A disconnected browser is expected before the user loads the extension. When verifying an upgrade, compare the running companion's build ID with the display version on MAFW's extension Details page after loading the new folder. Never print tokens, prompts or browser data.
4. **Open the guide.** Current source builds open a local setup tab automatically. To reopen it, run `npm run mafw -- guide` from source or the installed **guide** script when present. Keep the setup URL private. If the guide is unavailable, give the user the absolute path to the installed `extension` folder, or the checkout's `extension` folder for a source install. Guide them through [Load the extension](#2-load-the-extension). After they finish, rerun status and confirm **Browser extension connected**. If the user needs to sign in, name the CLI and let them authenticate.
5. **Leave the first prompt to the user.** Suggest [the example.com test](#3-make-a-change). A live request can share page content with the provider and spend quota.

</details>

## Quick start

**Guided setup** opens a temporary local tab, checks your coding CLI, and walks you through adding the extension. It detects the connection and **Allow user scripts** automatically. Only you can approve browser permissions. Reopen the **guide** script or run `npm run mafw -- guide` after 30 minutes. Use `MAFW_NO_GUIDE=1` for unattended installs.

The published [v0.3.0 beta](https://github.com/olafmeneses/mafw/releases/tag/v0.3.0) predates the guide. Use the source steps below for guided setup or follow the manual steps with those installers.

### 1. Download and run setup

Open **Chrome or Brave (138+)** once before installing. If switching from a source service, run `npm run mafw -- uninstall` in the old checkout first. Keep your saved data in `~/.mafw`. Then choose one installer. Node.js and the extension are included, and you don't need Git, npm, or an administrator account. For this private repo, sign in to GitHub with an account that has access.

| Download | Run it | Installed extension folder |
| --- | --- | --- |
| [Windows x64](https://github.com/olafmeneses/mafw/releases/download/v0.3.0/MAFW-Windows-X64-Setup.exe) | Double-click **MAFW-Windows-X64-Setup.exe**. | `%LOCALAPPDATA%\MAFW\extension` |
| [Mac with Apple Silicon](https://github.com/olafmeneses/mafw/releases/download/v0.3.0/MAFW-macOS-ARM64-Setup.dmg) | Open the disk image, then double-click **Install MAFW**. | `~/Library/Application Support/MAFW/extension` |
| [Intel Mac](https://github.com/olafmeneses/mafw/releases/download/v0.3.0/MAFW-macOS-X64-Setup.dmg) | Open the disk image, then double-click **Install MAFW**. | `~/Library/Application Support/MAFW/extension` |
| [Linux x64 with systemd](https://github.com/olafmeneses/mafw/releases/download/v0.3.0/MAFW-Linux-X64-Setup.run) | In a terminal, run `sh ~/Downloads/MAFW-Linux-X64-Setup.run` (adjust the path if you saved it elsewhere). | `~/.local/share/MAFW/extension` |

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

Setup shows the exact installed path and saves a **Finish setup.html** guide in the MAFW program folder. Load the extension once in **one browser profile**; that profile gets access to the saved changes and job history. Disable MAFW in other profiles first.

**Upgrading from source or changing folders?** Stay in the original profile. Use **Load unpacked** below to select the new folder, even if MAFW is listed. Chrome recognizes the same extension ID and keeps its storage. **Reload** reads the old folder. Removing the extension erases its pairing ID. If the installed folder stayed the same, use **Reload** and continue at step 3.

1. Open `chrome://extensions` or `brave://extensions` and enable **Developer mode**. Keep it enabled for this unpacked extension.
2. Click **Load unpacked** and select the installed **extension** folder from the table. On macOS press **⌘⇧G** in the file chooser to paste the path.
3. Open MAFW’s **Details**, enable **Allow user scripts** and pin MAFW to the toolbar. This separate switch lets Chrome run the website changes you request. [How user scripts work](docs/user-scripts.md).
4. Run **status** again and check for **Browser extension connected**. For a desktop install, match the build ID with the version in **Details**. Reload affected tabs.

### 3. Make a change

**Background repairs are off by default.** Checks still report breakage. In the popup, choose **⋯ → Repair mode** to opt in. Both **Ask** and **Auto** can send page context and spend quota in the background. Ask waits for approval before applying a fix.

Sign in to a supported coding CLI on this computer (Claude Code, Codex, OpenCode, or Antigravity). Your chosen provider can receive page context and use quota, so start with a public page. Open [example.com](https://example.com), press **Alt+M**, choose a connected model and type **Make the heading purple**. Press Enter and keep the tab active while MAFW checks the result. Reload the page to see the change persist. Open MAFW in the toolbar and turn the change off to restore the page.

## If something goes wrong

| Symptom | Try this |
| --- | --- |
| Companion disconnected | Run the **status** script in the installed MAFW program folder. If the folder changed, use **Load unpacked** with the path from **status** in the same profile. From source use `npm run mafw -- status`. |
| Paired with another browser profile | Use the original profile or [switch profiles](#switch-browser-profiles). Removing and reinstalling the extension creates a new profile ID. |
| Browser installed after setup | Open it once, rerun the installer and reload MAFW. |
| No models | Sign in to the CLI, then use **Manage models → Refresh**. Restart the companion if your PATH changed. |
| Shortcut does nothing | Try **Modify this page** from the toolbar on an ordinary website. Check `chrome://extensions/shortcuts`. Browser settings and store pages are restricted. |
| No microphone | Typing works without voice setup. [Install optional offline dictation](docs/guide.md#voice). |

## Keep it running, update or remove

- **Update** by running the [v0.3.0 beta installer](https://github.com/olafmeneses/mafw/releases/tag/v0.3.0) and [loading the extension](#2-load-the-extension) from the installed folder. The build ID in **status** should match the one in the extension's display version. From source, stop the old copy, update the checkout, run `npm run setup` and reload the extension.
- **Remove** MAFW from your browser, then run the **uninstall** script in the installed MAFW program folder (one level above `extension`). From source use `npm run mafw -- uninstall`. This stops the login service and removes browser registration. You can then remove the installed MAFW program folder. Your saved changes in `~/.mafw` and optional voice downloads in `~/.cache/mafw` are preserved.

### Switch browser profiles

This transfers access to **all** saved changes and job history, not a clean copy.

1. Remove MAFW from the old profile and disable it in all others. Reload affected tabs. Stopping the companion alone does not stop cached scripts from running offline.
2. Stop the companion (use the uninstall script above for a login service, or Ctrl+C in the foreground). Rename only `~/.mafw/browser-profile` to `browser-profile.bak` (`%USERPROFILE%\.mafw` on Windows, or your custom `MAFW_HOME`). Leave the rest of the folder intact.
3. Restart the companion or rerun the installer. Load or re-enable MAFW only in the desired profile. The first successful connection pairs it again.

## Development

[![CI](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml/badge.svg)](https://github.com/olafmeneses/mafw/actions/workflows/ci.yml)

MAFW is [MIT licensed](LICENSE). The [contributor guide](CONTRIBUTING.md) covers the project layout and tests. The extension includes [Inter](extension/assets/fonts/inter-OFL.txt) and [Geist Mono](extension/assets/fonts/geistmono-OFL.txt) under the SIL Open Font License.
