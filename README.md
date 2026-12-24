# Quick Open HTML

Opens `.html` files in VS Code's integrated browser instead of the text editor. Works in WSL and other remote windows without `workbench.browser.enableRemoteProxy`.

- Click an HTML file to see the page. Save it, or a file it loaded, and the page reloads.
- **Open Source** in the title bar of the preview (or in the Explorer menu) shows the text. Diffs always stay text.
- Close the last preview and the server stops, together with its port forwarding.

To keep the text editor as the default, turn off `quickOpenHtml.openOnClick`.

## What the server gives out

It listens on `127.0.0.1` only, and every preview has a random address. A page can load:

- itself,
- web files (HTML, styles, scripts, images, fonts, audio, video) in or below its own folder,
- web files elsewhere in the workspace, only if the page, its styles or its scripts name them with a relative path.

Hidden files and data files such as `.json` are refused. Allow more types with `quickOpenHtml.additionalExtensions`. **Quick Open HTML: Show Log** lists what was refused.

## Limits

- Paths that start with `/` do not work, the same as when a file is opened directly in a browser.
- Search results and "Go to File" also open the preview. Use **Open Source** there.
- After a window reload, click the file again. Its old browser tab is reused.

## Development

`npm test` runs everything. On a Windows drive in WSL, set `VSCODE_TEST_PATH` to the `code` binary of a VS Code copy on the Linux disk. `F5` starts a window with the extension.

To release, change the version with `npm version <version> --no-git-tag-version`, commit it, and push a tag with the same number, such as `v0.1.1`. The [publish workflow](https://github.com/huntertran/quick-open-html/blob/main/.github/workflows/publish.yml) tests, packages and publishes it.
