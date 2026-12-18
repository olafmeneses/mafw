# Security and privacy

MAFW runs a local companion and a browser extension. Treat the companion, your chosen CLI and its provider as part of the trust boundary.

## What gets access

- **Sites and tabs.** The extension requests access to all URLs so you can select elements, capture the active tab and run saved scripts on matching sites. A saved change can read and modify content on every page it matches, even while the companion is stopped. Disable it in the popup or remove the extension to stop future injections. Reload affected tabs.
- **Native messaging.** Chrome launches a local helper to connect the extension to the companion on loopback (default port 47771). The key in the extension manifest is public and keeps its ID stable. The companion token in `~/.mafw/token` is private.
- **Coding agents.** Jobs can inspect and interact with a live tab. Prompts, page context, URLs, selected elements, screenshots, attached files and model output can reach your CLI provider and be retained under its policies. A page may contain misleading instructions. Avoid sensitive tabs, use a separate browser profile for testing and review changes before relying on them.
- **Repairs.** The default is **Off**. If you enable **Ask**, MAFW drafts and checks a fix before asking whether to apply it. That can open a page in another window, send context to the change’s selected model and use agent quota before approval. Repairs pause if no model is selected or it is unavailable. Auto can also apply passing fixes without approval. Off only reports breakage unless you request a repair.
- **Microphone.** Optional dictation records through the local companion. Model setup downloads dependencies and weights. Transcription runs locally. A submitted transcript becomes part of the agent prompt.

## Local data

Protect `~/.mafw/` as private. It can contain configuration, prompts, scripts, job history, screenshots, attached files and authentication material. Custom command adapters run with your account's permissions. Only use adapters you trust. Removing the extension does not erase the companion's data or your provider's records.

## Report a security issue

Contact [@olafmeneses](https://x.com/olafmeneses) privately to arrange a secure channel. Share the affected version, potential impact and a minimal example using synthetic data. Keep credentials, raw browser profiles, screenshots of private pages and exploit details out of public issues.

## Guided setup

The setup tab runs on a temporary loopback port for 30 minutes. It uses a separate random session key and does not receive the companion token. The guide displays the extension folder, build, connection and permission state, and names of signed-in providers with available models. Sign in through your CLI. Keep the setup URL private. Opening the guide does not submit a page or consume agent quota.
