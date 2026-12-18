![MAFW — Modify Any F*cking Website](docs/banner.png)

Press **Alt+M** in Chrome or Brave to ask your coding agent to change a website. MAFW saves the change in your browser and checks it when you return.

## Install with your agent

Paste this into your coding agent on the computer where you browse.

```text
Install https://github.com/olafmeneses/mafw using the README’s agent setup steps.
Check for an existing install first. Verify the companion and extension.
Leave sign-in, browser permissions and the first website change to me.
```

### Agent setup steps

1. Check the OS, CPU, browser, coding CLI and existing MAFW service. Reuse a working install unless the user requested an update. Preserve saved changes and configuration.
2. Run the matching installer below. See [private downloads and source setup](docs/setup.md) if needed. Keep the local guide URL private.
3. Run **status** in the folder above `extension` or `npm run mafw -- status` from source. After the user approves setup, confirm **Browser extension connected**. On upgrades, match the build ID with the version in extension **Details**. Never print tokens, prompts or browser data.

## Quick start

Open **Chrome or Brave 138+** once. Sign in to **Claude Code, Codex, OpenCode or Antigravity** on this computer.

Choose a **v0.4.0 beta** installer. GitHub access is required. The installers include Node.js and are unsigned. If blocked, use [source setup](docs/setup.md#install-from-source).

| Download | Run it | Installed extension folder |
| --- | --- | --- |
| [Windows x64](https://github.com/olafmeneses/mafw/releases/download/v0.4.0/MAFW-Windows-X64-Setup.exe) | Double-click **MAFW-Windows-X64-Setup.exe**. | `%LOCALAPPDATA%\MAFW\extension` |
| [Mac with Apple Silicon](https://github.com/olafmeneses/mafw/releases/download/v0.4.0/MAFW-macOS-ARM64-Setup.dmg) | Open the disk image, then double-click **Install MAFW**. | `~/Library/Application Support/MAFW/extension` |
| [Intel Mac](https://github.com/olafmeneses/mafw/releases/download/v0.4.0/MAFW-macOS-X64-Setup.dmg) | Open the disk image, then double-click **Install MAFW**. | `~/Library/Application Support/MAFW/extension` |
| [Linux x64 with systemd](https://github.com/olafmeneses/mafw/releases/download/v0.4.0/MAFW-Linux-X64-Setup.run) | In a terminal, run `sh ~/Downloads/MAFW-Linux-X64-Setup.run` (adjust the path if you saved it elsewhere). | `~/.local/share/MAFW/extension` |

1. Follow the local guide. Open `chrome://extensions` or `brave://extensions`, enable **Developer mode** and choose **Load unpacked**. Select the folder above in one browser profile.
2. In MAFW’s **Details**, enable **Allow user scripts**. The guide confirms the connection and permissions.
3. On [example.com](https://example.com), press **Alt+M**, choose a model and enter **Make the heading purple**. Keep the tab active, then reload to check the change. Turn it off in the toolbar popup.

Your provider can receive page content and use quota. Background repairs are off by default.

**Upgrading?** [Stop the old source service](docs/setup.md#install-from-source) before switching to a desktop installer. Keep the same profile. Use **Reload** if the folder stayed the same or **Load unpacked** if it moved. Removing the extension erases its pairing ID. [Update or uninstall](docs/setup.md#keep-it-running-update-or-remove).

[Troubleshooting](docs/setup.md#if-something-goes-wrong) · [Switch browser profiles](docs/setup.md#switch-browser-profiles) · [Voice](docs/guide.md#voice) · [User guide](docs/guide.md) · [Privacy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)
