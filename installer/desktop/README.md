# Moggcord Desktop

Moggcord's own Discord app for Windows: Discord's web app in a window of its own, with every Moggcord plugin and theme built in.

It does not patch Discord's desktop app. When Discord replaces that app with its native client (Phoenix), JavaScript mods can no longer load into it, but Moggcord Desktop keeps working, because it brings its own window.

## How it works

- A Tauri window with WebView2 opens `https://discord.com/app`.
- Moggcord's web build (`pnpm buildWeb`, `dist/browser/extension.js`) is embedded in the app and runs in Discord's page before Discord starts, like the browser extension.
- Styles and the Quick CSS editor files are served from `https://moggcord.localhost/`.
- Discord's content security policy is bypassed for its own page through WebView2's DevTools protocol, as the extension does with its header rule.
- Microphone, camera, notifications and clipboard are allowed for discord.com only. Links to other sites open in your browser.

## Build

```sh
pnpm buildWeb
cargo build --release --manifest-path installer/Cargo.toml -p moggcord-desktop
```

The app is `installer/target/release/moggcord-desktop.exe`. The release workflow keeps it as the `moggcord-desktop-windows` artifact.
