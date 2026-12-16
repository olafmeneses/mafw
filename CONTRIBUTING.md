# Contributing to MAFW

Use Linux with Node.js 22.12 or later and npm. Run from the repository root.

```sh
npm ci --ignore-scripts
npm test
npm run browser:install
npm run e2e
```

The browser installer downloads the Chrome for Testing version paired with Puppeteer into `.cache/`. To use an existing Chrome for Testing executable, set `MAFW_E2E_CHROME` to its absolute path instead. Run `npm run check` to repeat both suites. The automated tests use fixtures and fake agents. No paid account is required.

## Where to work

| Directory | Responsibility |
| --- | --- |
| `extension/src/bg` | Browser events, companion connection and script registration |
| `extension/src/picker`, `popup`, `models` | Page composer, toolbar and provider settings |
| `extension/src/runtime`, `shared` | Page scripts, selectors and shared UI |
| `companion/src` | Local server, agent adapters, jobs, storage and voice |
| `companion/test`, `tests/extension`, `tests/e2e` | Unit, browser and integration coverage |

Load `extension/` directly for manual testing. Reload it in the browser after edits, then refresh the page. Restart the companion after changing its code. See [test details](tests/README.md).

## Pull requests

Use a focused branch from main. Describe the user-visible change, how to reproduce it and which tests you ran. Include a regression test for fixes. For UI work, use synthetic pages and redact account information. Explain changes to permissions, agent access, storage or network traffic. Never attach a real browser profile or MAFW home.

CI runs unit tests on Node 22 and 24, browser tests on Linux and a scan of the checked-out files. Keep the lockfile in sync with dependency changes. See [SECURITY.md](SECURITY.md) for private reporting.

## Desktop builds

Run `node --test tests/desktop.test.js`, `node scripts/bundle.js` and `node scripts/test-bundle.js` on the target OS. Packaging copies the current Node runtime, its license, the production WebSocket dependency and the application files into an archive under `dist/`. Use an official Node distribution. Desktop CI also tests Chrome on each platform and login registration on disposable Windows and macOS runners. Artifacts expire after 30 days. Maintainers can run the Desktop workflow manually to rebuild.
