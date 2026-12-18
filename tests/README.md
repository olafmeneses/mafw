# Tests

- `npm run e2e`: end-to-end tests in `tests/e2e/*.test.js` (node:test, run one file at a time). Each file starts the fixture site (`tests/fixtures/server.js`, v1/v2 DOM), a companion on a random port with a temp `MAFW_HOME` and `agent: "fake"` (`tests/e2e/fake-agent.js`), and Chrome for Testing with the unpacked extension in a temp profile.
- Run `npm ci --ignore-scripts` and `npm run browser:install` with Node 22.12+, or point `MAFW_E2E_CHROME` at an installed Chrome for Testing binary.
- Runs headless (new headless supports extensions and userScripts). `MAFW_E2E_HEADFUL=1` shows the browser; `MAFW_E2E_KEEP=1` keeps the temp profile and `MAFW_HOME` (companion.log, fake-agent.log, jobs/).
- The extension's key: Chrome on Linux reads native messaging hosts from `<user-data-dir>/NativeMessagingHosts`, so the harness (and `tests/extension/launch.js` with `mafwHome`) installs the `dev.mafw.companion` host into the temp profile, pointing at the temp `MAFW_HOME`. The companion runs with `MAFW_NATIVE_DIRS` set to that dir, so tests never write into your real browsers. No test-only key path exists in the extension.
- "Allow user scripts" is switched on automatically through `chrome.developerPrivate` (see the top of `tests/e2e/harness.js`).
- Run the fixture alone: `node tests/fixtures/server.js 8080`, then `curl -XPOST localhost:8080/__version/2`.

## Upgrade and live agent checks

- The Chrome upgrade test loads a minimal legacy extension and then replaces it from another folder. To exercise a real old checkout, run `MAFW_LEGACY_EXTENSION=/absolute/path/to/old/extension node --test tests/e2e/upgrade.test.js`.
- With a signed-in CLI, `ONLY=Fixture node tests/e2e/real-agent.mjs codex` uses real quota for a synthetic banner and its repair. Substitute `claude` to test Claude Code. The test deliberately enables Auto in its disposable profile. Without `ONLY`, it also submits page context from public sites. A failed job or failed reload check exits nonzero.

## Guided desktop setup

After building the desktop package and installing Chrome for Testing, run `node scripts/test-guide.js`. It loads the packaged guide, starts a disposable companion and walks Chrome through extension installation, Details and the user-script permission. The login probe uses synthetic Codex discovery data. The folder opener is intercepted. Windows native registration is limited to disposable GitHub runners. Screenshots are saved under `dist/screenshots/`.
