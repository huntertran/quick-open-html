# Quick Open HTML

Idea from 24 December 2026. A first version (0.1.0) is built.

## Goal

Clicking an `.html` file in a WSL window opens it in VS Code's integrated browser instead of the text editor. Closing the preview stops its server and the port forwarding by itself.

## Rules

- Do not use `workbench.browser.enableRemoteProxy`, because it could be a security risk. Without it the integrated browser cannot open WSL files directly, so the extension needs its own small server.
- Listen on `127.0.0.1` only, on a free port, and serve as little as possible. Never the whole workspace, because it can hold private files.
- Keep an easy way to the source code, and reload the page when the file is saved.

## Check first

- [x] Can a closed browser tab be matched to its file? Yes. The stable API hides the URL, but the tab object right after opening can be remembered. The page's own connection to the server confirms it.
- [x] Does the port leave the Ports tab when the server stops? Not by itself, according to the source of VS Code 1.151.1. The extension calls `remote.tunnel.closeInline` for its port. Confirmed in a real WSL window.

## Notes

- Open the page with the command `workbench.action.browser.open`. Notice the closed tab with `vscode.window.tabGroups.onDidChangeTabs`, then stop the server when no preview is left.
- Live Preview (`ms-vscode.live-server` 0.4.20) does not stop its server when it uses the integrated browser. The timer in `livePreview.serverKeepAliveAfterEmbeddedPreviewClose` only starts for its own panel.
- `austin-spagnolo.simple-html-viewer` needs no port, but shows WSL files in a webview, not in the integrated browser.
- `kyoriki.html-preview-first-live` opens HTML files in the integrated browser through Live Preview. Its code is an example of how to follow browser tabs.
