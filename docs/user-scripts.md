# What “Allow user scripts” permits

MAFW uses Manifest V3. It needs both the `userScripts` permission and access to the site on which a script runs. It requests access to all sites so people can pick a website at runtime. Restricting site access in Chrome can prevent changes on that site. Browser settings, store pages and other protected pages cannot be customized.

## The two switches

- **Developer mode** lets you load the unpacked extension. Keep it on. Chrome can disable an unpacked extension on reload if it is off.
- **Allow user scripts** is a separate per-extension switch on Chrome 138 and newer. MAFW requires that version or later. Before Chrome 138, Developer mode also controlled access to this API.

Only the browser user can grant access. MAFW checks availability by calling `getScripts`, since an existing worker can retain the API object after permission is revoked. If the popup still shows setup after a change, reload the extension and the page.

## Which code runs

The picker uses packaged extension files. When you request a change, your local companion can send page context and screenshots to the selected agent. The agent can inspect the live tab and run draft code during preview. A successful preview is a functional check, not a security review. Do not try this on sensitive pages.

MAFW registers saved changes with `chrome.userScripts` for their configured URL patterns. Scripts default to the isolated `USER_SCRIPT` world. A change using `MAIN` shares the site's JavaScript environment. The isolated world still sees the page DOM. Checks can report results through the extension's user-script messaging channel.

Scripts can keep running while the companion is stopped. Chrome clears registrations on extension update. MAFW rebuilds enabled registrations from saved state when the worker restarts. To stop a change, disable it in the popup and reload affected tabs. To stop all scripts, revoke access or disable the extension and reload the tabs. Set repairs to **Off** to prevent background repair attempts.

## Distribution

Chrome documents the API for scripts provided by users. Its Web Store remote-code exception is limited to the API's intended use. The policy does not expressly approve every agent-generated script or automatic repair. This project distributes unpacked builds and makes no Web Store approval claim.

- [Chrome userScripts API and permission checks](https://developer.chrome.com/docs/extensions/reference/api/userScripts)
- [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
- [Manifest V3 remote code requirements](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements)
- [API use policy](https://developer.chrome.com/docs/webstore/program-policies/api-use)
