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

Run `node --test tests/desktop.test.js`, `node scripts/bundle.js` and `node scripts/test-bundle.js` on the target OS. Use an official Node distribution. Packaging bundles Node, its license, the extension and the production dependency into a Windows setup executable, macOS disk image, or Linux self-extracting installer in `dist/`. The packaged companion and extension report the same Git commit ID; builds from a dirty tree are labeled `local` and CI rejects them. Desktop CI also tests Chrome on all targets and login registration on disposable Windows and macOS runners.

Actions artifacts are for short-lived test builds, not user downloads. To prepare a release, manually run **Desktop** on `main` with `release_tag` set to the tag matching `package.json` (for example `v0.2.0`). After all four desktop jobs pass, the workflow creates a **draft** Release at the tested commit, with all four installers and SHA-256 checksums. Before publishing, verify the release target and downloads, smoke-test on the supported platforms, and review the release notes. For a beta, update the versioned download links in the README and mark the draft as a prerelease before publishing. Publishing does not change repository visibility or remove the browser's manual permissions.
