import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import * as vscode from 'vscode';
import type { PreviewManager } from '../../src/previewManager';

const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs);
const active = () => vscode.window.tabGroups.activeTabGroup.activeTab;
const labels = () => tabs().map((t) => `${t.label}${t.input ? '' : ' [browser]'}`);

async function until(what: string, condition: () => boolean | Promise<boolean>, ms = 15000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      assert.fail(`timed out: ${what}; tabs: ${labels().join(', ')}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

const refused = (port: number) =>
  new Promise<boolean>((resolve) => {
    http.get({ host: '127.0.0.1', port, agent: false }, (r) => { r.resume(); resolve(false); })
      .on('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ECONNREFUSED'));
  });

describe('Quick Open HTML', () => {
  let manager: PreviewManager;
  const folder = vscode.workspace.workspaceFolders![0].uri;
  const index = vscode.Uri.joinPath(folder, 'index.html');
  const about = vscode.Uri.joinPath(folder, 'pages/about.html');
  const click = (uri: vscode.Uri) => vscode.commands.executeCommand('vscode.open', uri);
  // The label becomes the page title only after the page really loaded in the integrated browser.
  const shown = (title: string) => until(`${title} is shown`, () => active()?.label === title && active()?.input === undefined);
  const stopped = async (port: number) => {
    await until('no previews are left', () => manager.state.previews.length === 0 && manager.state.port === undefined);
    assert.ok(await refused(port), 'the port is closed');
  };

  before(async () => {
    const extension = vscode.extensions.getExtension<{ manager: PreviewManager }>('huntertran.quick-open-html')!;
    manager = (await extension.activate()).manager;
  });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllGroups');
    await until('everything stopped', () => manager.state.port === undefined);
  });

  it('opens a click in the browser, leaves no other tab, and stops when the tab closes', async () => {
    await click(index);
    await shown('Fixture index');
    await until('only the browser tab is left', () => tabs().length === 1);
    const port = manager.state.port!;
    assert.equal(manager.activePreview?.fsPath, index.fsPath);
    await vscode.window.tabGroups.close(active()!);
    await stopped(port);
  });

  it('keeps the server until the last of two previews closes', async () => {
    await vscode.commands.executeCommand('quickOpenHtml.open', index);
    await shown('Fixture index');
    await vscode.commands.executeCommand('workbench.action.keepEditor');
    const port = manager.state.port!;
    await vscode.commands.executeCommand('quickOpenHtml.open', about);
    await shown('Fixture about');
    assert.equal(tabs().length, 2);
    await vscode.window.tabGroups.close(tabs().find((t) => t.label === 'Fixture index')!);
    await until('one preview is left', () => manager.state.previews.length === 1);
    assert.equal(manager.state.port, port);
    assert.deepEqual(manager.state.previews, [about.fsPath]);
    await vscode.window.tabGroups.close(active()!);
    await stopped(port);
  });

  it('reuses the tab of a file that is already open', async () => {
    await click(index);
    await shown('Fixture index');
    await click(index);
    await until('one tab', () => tabs().length === 1 && active()?.label === 'Fixture index');
    assert.equal(manager.state.previews.length, 1);
  });

  it('stays alive when the tab moves to another group, and stops when that group closes', async () => {
    await click(index);
    await shown('Fixture index');
    await until('only the browser tab is left', () => tabs().length === 1);
    const port = manager.state.port!;
    await vscode.commands.executeCommand('vscode.openWith', about, 'default');
    await vscode.window.showTextDocument(about, { preview: false });
    await click(index);
    await shown('Fixture index');
    await vscode.commands.executeCommand('workbench.action.moveEditorToNextGroup');
    await until('two groups', () => vscode.window.tabGroups.all.length === 2);
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(manager.state.port, port);
    assert.equal(manager.activePreview?.fsPath, index.fsPath);
    await vscode.window.tabGroups.close(vscode.window.tabGroups.activeTabGroup);
    await stopped(port);
  });

  it('reloads the page when the file changes', async () => {
    // A file of its own: other test runs may use the fixtures at the same time.
    const file = vscode.Uri.joinPath(folder, `reload-${process.pid}.html`);
    const page = (title: string) => `<!DOCTYPE html><title>${title}</title>`;
    await writeFile(file.fsPath, page('Fixture before'));
    try {
      await click(file);
      await shown('Fixture before');
      await writeFile(file.fsPath, page('Fixture after'));
      await shown('Fixture after');
      const document = await vscode.workspace.openTextDocument(file);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(file, new vscode.Range(0, 0, document.lineCount, 0), page('Fixture saved'));
      await vscode.workspace.applyEdit(edit);
      await document.save();
      await until('the saved page is shown', () => labels().includes('Fixture saved [browser]'));
    } finally {
      await rm(file.fsPath);
    }
  });

  it('opens the source from the preview as text', async () => {
    await click(index);
    await shown('Fixture index');
    await vscode.commands.executeCommand('quickOpenHtml.openSource');
    await until('the text editor is active', () => vscode.window.activeTextEditor?.document.uri.fsPath === index.fsPath);
    assert.ok(active()?.input instanceof vscode.TabInputText);
  });

  it('leaves diffs and the opt-out setting to the text editor', async () => {
    await vscode.commands.executeCommand('vscode.diff', index, about);
    await until('a text diff', () => active()?.input instanceof vscode.TabInputTextDiff);
    const config = vscode.workspace.getConfiguration('quickOpenHtml');
    await config.update('openOnClick', false, vscode.ConfigurationTarget.Global);
    try {
      await click(index);
      await until('a text tab', () => active()?.input instanceof vscode.TabInputText);
      assert.equal(manager.state.port, undefined);
    } finally {
      await config.update('openOnClick', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
