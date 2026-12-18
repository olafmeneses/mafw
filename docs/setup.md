# MAFW setup reference

[Quick start](../README.md#quick-start) · [Troubleshooting](#if-something-goes-wrong) · [Updates and removal](#keep-it-running-update-or-remove) · [Switch browser profiles](#switch-browser-profiles)

## Install from source

Use Node.js 22.12+ and npm. If switching from a source service to a desktop installer, run `npm run mafw -- uninstall` in the old checkout first. Keep `~/.mafw`.

Download and extract the source or clone the repository. Open a terminal in the project folder and run:

```sh
npm run setup
```

This installs production dependencies, registers the native host and starts the login service. Keep the checkout in place and select its `extension/` folder in [Quick start](../README.md#quick-start). On Windows the source install uses the .NET Framework 4 compiler. To run in the foreground instead, use `npm ci --omit=dev --ignore-scripts` followed by `npm start` and keep the terminal open.

## Guided setup

Setup starts the companion at sign-in. The local guide expires after 30 minutes. Reopen it with the installed **guide** script or `npm run mafw -- guide` from source. Keep its URL private. Set `MAFW_NO_GUIDE=1` for unattended installs.

If the tab cannot open, use **Finish setup.html** in the installed MAFW folder. On macOS, press **⌘⇧G** in the file chooser to paste the extension path. [How user scripts work](user-scripts.md).

For private downloads, sign in with a GitHub account that has repository access. With authenticated GitHub CLI access, replace `TAG` with the README version including the leading `v`, `ASSET` with the exact installer filename and `DESTINATION` with a local folder.

```sh
gh release download TAG --repo olafmeneses/mafw --pattern ASSET --dir DESTINATION
```

## If something goes wrong

| Symptom | Try this |
| --- | --- |
| Companion disconnected | Run the **status** script in the installed MAFW program folder. If the folder changed, use **Load unpacked** with the path from **status** in the same profile. From source use `npm run mafw -- status`. |
| Paired with another browser profile | Use the original profile or [switch profiles](#switch-browser-profiles). Removing and reinstalling the extension creates a new profile ID. |
| Browser installed after setup | Open it once, rerun the installer and reload MAFW. |
| No models | Sign in to the CLI, then use **Manage models → Refresh**. Restart the companion if your PATH changed. |
| Shortcut does nothing | Try **Modify this page** from the toolbar on an ordinary website. Check `chrome://extensions/shortcuts`. Browser settings and store pages are restricted. |
| No microphone | Typing works without voice setup. [Install optional offline dictation](guide.md#voice). |

## Keep it running, update or remove

- **Update** by running the [matching installer](../README.md#quick-start) and [loading the extension](../README.md#quick-start) from the installed folder. The build ID in **status** should match the one in the extension's display version. From source, stop the old copy, update the checkout, run `npm run setup` and reload the extension.
- **Remove** MAFW from your browser, then run the **uninstall** script in the installed MAFW program folder (one level above `extension`). From source use `npm run mafw -- uninstall`. This stops the login service and removes browser registration. You can then remove the installed MAFW program folder. Your saved changes in `~/.mafw` and optional voice downloads in `~/.cache/mafw` are preserved.

### Switch browser profiles

This transfers access to **all** saved changes and job history, not a clean copy.

1. Remove MAFW from the old profile and disable it in all others. Reload affected tabs. Stopping the companion alone does not stop cached scripts from running offline.
2. Stop the companion (use the uninstall script above for a login service, or Ctrl+C in the foreground). Rename only `~/.mafw/browser-profile` to `browser-profile.bak` (`%USERPROFILE%\.mafw` on Windows, or your custom `MAFW_HOME`). Leave the rest of the folder intact.
3. Restart the companion or rerun the installer. Load or re-enable MAFW only in the desired profile. The first successful connection pairs it again.

## Font licenses

[Inter](../extension/assets/fonts/inter-OFL.txt) and [Geist Mono](../extension/assets/fonts/geistmono-OFL.txt) use the SIL Open Font License.
