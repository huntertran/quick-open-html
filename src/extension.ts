import * as vscode from 'vscode';
import { PreviewManager } from './previewManager';

let manager: PreviewManager | undefined;

export function activate(context: vscode.ExtensionContext): { manager: PreviewManager } {
  const log = vscode.window.createOutputChannel('Quick Open HTML', { log: true });
  const previews = new PreviewManager(log);
  manager = previews;

  const openSource = (uri: vscode.Uri) => vscode.commands.executeCommand('vscode.openWith', uri, 'default');
  const openPreview = async (uri: vscode.Uri) => {
    try {
      await previews.open(uri);
    } catch (error) {
      log.error(`Could not open ${uri.toString()}: ${String(error)}`);
      void vscode.window.showErrorMessage(`Quick Open HTML: ${error instanceof Error ? error.message : String(error)}`);
      await openSource(uri);
    }
  };

  context.subscriptions.push(
    log,
    previews,
    vscode.window.registerCustomEditorProvider('quickOpenHtml.opener', new Opener(openPreview, openSource)),
    vscode.commands.registerCommand('quickOpenHtml.open', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (target?.scheme === 'file') {
        await openPreview(target);
      }
    }),
    vscode.commands.registerCommand('quickOpenHtml.openSource', async (uri?: vscode.Uri) => {
      // From the title bar of a browser tab the argument is the internal address of the tab, not a file.
      const target = uri?.scheme === 'file' ? uri : previews.activePreview;
      if (target) {
        await openSource(target);
      }
    }),
    vscode.commands.registerCommand('quickOpenHtml.showLog', () => log.show()),
  );
  return { manager: previews };
}

export function deactivate(): Promise<void> | undefined {
  return manager?.shutdown();
}

/**
 * Takes the click on an HTML file. Its own tab is only a stepping stone: it opens the browser tab and closes itself.
 * A custom editor keeps VS Code's own ways back to the text: diffs, "Reopen Editor With" and `workbench.editorAssociations`.
 */
class Opener implements vscode.CustomReadonlyEditorProvider {
  constructor(
    private readonly openPreview: (uri: vscode.Uri) => Promise<void>,
    private readonly openSource: (uri: vscode.Uri) => Thenable<unknown>,
  ) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => undefined };
  }

  resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): void {
    // Not awaited: the editor has to finish opening before another one can take its place.
    // Other schemes, such as an old version from git, have no file that could be served.
    const opened = document.uri.scheme === 'file' ? this.openPreview(document.uri) : this.openSource(document.uri);
    void Promise.resolve(opened).finally(() => panel.dispose());
  }
}
