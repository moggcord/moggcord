# Moggcord Web

Moggcord for Discord Web as a Manifest V3 extension for Chrome, Edge, Brave, Opera and Opera GX. It loads Moggcord on Discord's `/app` and `/channels` pages and brings a toolbar popup in the Moggcord Mobile look.

<p align="center">
  <img src="preview.webp" width="820" alt="Moggcord Web toolbar popup on any tab, on a Discord Web tab where Moggcord is running and on a Discord Web tab that needs a reload">
</p>

## Install

Download `Moggcord-Web.zip` from the [latest release](https://github.com/moggcord/moggcord/releases/latest) or from [moggcord.cc](https://moggcord.cc/#browser-guide) and extract it to a permanent folder. Open your browser's extension manager, turn on **Developer mode** and choose **Load unpacked**. Then open https://discord.com/app and find **Moggcord Settings** in Discord's settings.

## Build from this repository

Use Node.js 24 and the pnpm version from `package.json`, then run this from the repository root:

~~~sh
pnpm install --frozen-lockfile
node browser/extension/rebuild.cjs
~~~

`rebuild.cjs` builds the web client, copies it to `browser/extension/dist/`, adds the local QuickCSS editor in `vendor/monaco/` and sets the extension version from `package.json`. Load `browser/extension` as an unpacked extension afterwards. The build output stays out of git.

## Toolbar popup

| State | When | What the popup shows |
| --- | --- | --- |
| Any tab | The current tab isn't Discord Web | Where to find Moggcord Settings |
| Running | Moggcord answers from the current Discord Web tab | Running on this tab |
| Needs a reload | The tab was opened before Moggcord loaded, or you signed in without reloading | A button that reloads the tab |

The popup only reads the address of the active tab, which the extension can see on Discord through its host permissions, and asks that tab's content script whether Moggcord is loaded. It works without the `tabs` permission.

## Files

| Path | Purpose |
| --- | --- |
| `manifest.json` | Extension manifest with access to Discord Stable, PTB and Canary |
| `content.js` | Passes extension URLs to Moggcord and answers the popup's status check |
| `rules.json` | Removes Discord's content security policy on `/app` and `/channels` so Moggcord can start |
| `popup.html`, `popup.css`, `popup.js`, `logo.png` | Toolbar popup |
| `icons/` | Toolbar and extension page icons |
| `fonts/` | Inter for the popup, under the SIL Open Font License 1.1 |
| `quickcss.html` | QuickCSS editor page used while building |
| `rebuild.cjs` | Builds the web client into this folder |
