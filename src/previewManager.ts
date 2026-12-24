import { createHash, randomBytes } from 'node:crypto';
import { unwatchFile, watchFile, type StatsListener } from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import { FileAccess, isInside, normalizeExtensions } from './server/access';
import { PreviewLifetime } from './server/lifetime';
import { HOST, PreviewServer } from './server/previewServer';
import { activeTab, allTabs, isPossibleBrowserTab, waitForActiveBrowserTab } from './tabs';

const BROWSER_COMMAND = 'workbench.action.browser.open';
const CLOSE_PORT_COMMAND = 'remote.tunnel.closeInline';
const RELOAD_DELAY_MS = 150;
const POLL_MS = 1000;
const MAX_WATCHED_FILES = 200;

interface Session {
  readonly uri: vscode.Uri;
  readonly key: string;
  /** Part of the key that is the same each time this file is previewed, to find its old tab again. */
  readonly fileId: string;
  readonly urlPath: string;
  readonly lifetime: PreviewLifetime;
  /** The files that the page loaded. */
  readonly watched: Map<string, StatsListener>;
  tab?: vscode.Tab;
  label?: string;
  reloadTimer?: NodeJS.Timeout;
}

export class PreviewManager implements vscode.Disposable {
  private readonly sessions = new Map<string, Session>();
  private readonly subscriptions: vscode.Disposable[];
  private server: PreviewServer | undefined;
  /** Opening and stopping run one after the other, so that a new preview never gets a server that is closing. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly log: vscode.LogOutputChannel) {
    this.subscriptions = [
      vscode.window.tabGroups.onDidChangeTabs(() => this.updateTabs()),
      // Closing a whole group does not report its tabs one by one.
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.updateTabs()),
      vscode.workspace.onDidSaveTextDocument((document) => {
        for (const session of this.sessions.values()) {
          // The page is checked by its own path too, because served paths have their links resolved.
          if (session.watched.has(document.uri.fsPath) || session.uri.fsPath === document.uri.fsPath) {
            this.scheduleReload(session);
          }
        }
      }),
    ];
  }

  /** For tests and the log. */
  get state(): { port: number | undefined; previews: string[] } {
    return { port: this.server?.port, previews: [...this.sessions.keys()] };
  }

  open(uri: vscode.Uri): Promise<void> {
    return this.enqueue(() => this.doOpen(uri));
  }

  /** The file shown by the active browser tab. */
  get activePreview(): vscode.Uri | undefined {
    const tab = activeTab();
    return tab && [...this.sessions.values()].find((s) => s.tab === tab)?.uri;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async doOpen(uri: vscode.Uri): Promise<void> {
    this.server ??= await this.startServer();
    const server = this.server;
    let session: Session;
    try {
      session = this.sessions.get(uri.fsPath) ?? (await this.createSession(uri, server));
    } catch (error) {
      await this.stopIfUnused();
      throw error;
    }

    // In a remote window this forwards the port and returns the address on the side of the browser.
    const external = await vscode.env.asExternalUri(vscode.Uri.parse(`http://${HOST}:${server.port}/`));
    const url = `http://${external.authority}/${session.key}/${session.urlPath}`;
    await vscode.commands.executeCommand(BROWSER_COMMAND, {
      url,
      // Also finds a tab that a window reload left behind with the address of a server that is gone.
      reuseUrlFilter: `http://*/*-${session.fileId}/**`,
    });
    const tab = await waitForActiveBrowserTab();
    if (tab) {
      this.assignTab(session, tab);
    } else {
      this.log.warn(`No tab found for ${uri.fsPath}; the preview ends when its page disconnects.`);
    }
    this.updateContext();
  }

  private async startServer(): Promise<PreviewServer> {
    const server = await PreviewServer.start((message) => this.log.info(message));
    this.log.info(`Server started on ${HOST}:${server.port}`);
    return server;
  }

  private async createSession(uri: vscode.Uri, server: PreviewServer): Promise<Session> {
    const file = uri.fsPath;
    const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    const root = folder && isInside(folder, file) ? folder : path.dirname(file);
    const fileId = createHash('sha256').update(file).digest('hex').slice(0, 12);
    const access = await FileAccess.create(file, root, () =>
      normalizeExtensions(vscode.workspace.getConfiguration('quickOpenHtml', uri).get<string[]>('additionalExtensions', [])),
    );
    const session: Session = {
      uri,
      key: `${randomBytes(16).toString('hex')}-${fileId}`,
      fileId,
      urlPath: path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/'),
      lifetime: new PreviewLifetime(() => void this.enqueue(() => this.end(session))),
      watched: new Map(),
    };
    server.add({
      key: session.key,
      access,
      onConnect: () => session.lifetime.connect(),
      onDisconnect: () => session.lifetime.disconnect(),
      onServed: (served) => this.watch(session, served),
    });
    this.sessions.set(file, session);
    this.log.info(`Preview opened: ${file}`);
    return session;
  }

  /**
   * Notices changes made outside the editor. This polls, because Windows drives in WSL (`/mnt/c`, ...) report no file
   * events, so `createFileSystemWatcher` never fires there. Saves in the editor do not wait for it.
   */
  private watch(session: Session, file: string): void {
    if (session.watched.has(file) || session.watched.size >= MAX_WATCHED_FILES) {
      return;
    }
    const listener: StatsListener = (current, previous) => {
      // mtimeMs is 0 while a file is missing, for example in the middle of a save that replaces it.
      if (current.mtimeMs !== 0 && (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size)) {
        this.scheduleReload(session);
      }
    };
    watchFile(file, { interval: POLL_MS, persistent: false }, listener);
    session.watched.set(file, listener);
  }

  private scheduleReload(session: Session): void {
    clearTimeout(session.reloadTimer);
    session.reloadTimer = setTimeout(() => this.server?.reload(session.key), RELOAD_DELAY_MS);
  }

  private assignTab(session: Session, tab: vscode.Tab): void {
    for (const other of this.sessions.values()) {
      if (other !== session && other.tab === tab) {
        other.tab = undefined;
        other.lifetime.setTab(false);
      }
    }
    session.tab = tab;
    session.label = tab.label;
    session.lifetime.setTab(true);
  }

  private updateTabs(): void {
    const tabs = new Set(allTabs());
    for (const session of this.sessions.values()) {
      if (session.tab && tabs.has(session.tab)) {
        session.label = session.tab.label;
      } else if (session.tab) {
        session.tab = undefined;
        session.lifetime.setTab(false);
      }
    }
    // A tab that moved to another group is a new object there. Its page, if it has the event script, is still connected.
    const owned = new Set([...this.sessions.values()].map((s) => s.tab));
    for (const session of this.sessions.values()) {
      if (session.tab || session.label === undefined || (session.lifetime.everConnected && !session.lifetime.connected)) {
        continue;
      }
      const moved = [...tabs].find((t) => isPossibleBrowserTab(t) && !owned.has(t) && t.label === session.label);
      if (moved) {
        owned.add(moved);
        this.assignTab(session, moved);
      }
    }
    this.updateContext();
  }

  private updateContext(): void {
    void vscode.commands.executeCommand('setContext', 'quickOpenHtml.previewActive', this.activePreview !== undefined);
  }

  private async end(session: Session): Promise<void> {
    // The same file may have been opened again while this waited in the queue.
    if (session.tab || session.lifetime.connected || this.sessions.get(session.uri.fsPath) !== session) {
      return;
    }
    this.dropSession(session);
    this.log.info(`Preview closed: ${session.uri.fsPath}`);
    await this.stopIfUnused();
  }

  private dropSession(session: Session): void {
    clearTimeout(session.reloadTimer);
    session.lifetime.dispose();
    session.watched.forEach((listener, file) => unwatchFile(file, listener));
    this.sessions.delete(session.uri.fsPath);
    this.server?.remove(session.key);
  }

  private async stopIfUnused(): Promise<void> {
    const server = this.server;
    if (!server || this.sessions.size > 0) {
      return;
    }
    this.server = undefined;
    const port = server.port;
    await server.stop();
    this.log.info(`Server stopped on ${HOST}:${port}`);
    if (vscode.env.remoteName) {
      await this.closeForwardedPort(port);
    }
  }

  /**
   * `asExternalUri` has no counterpart that ends the forwarding, and VS Code does not end it when the server stops.
   * This is the command behind "Stop Forwarding Port" in the Ports view, called with the fields it reads.
   */
  private async closeForwardedPort(port: number): Promise<void> {
    try {
      await vscode.commands.executeCommand(CLOSE_PORT_COMMAND, {
        tunnelType: 'Forwarded',
        remoteHost: HOST,
        remotePort: port,
        source: { source: 0, description: 'Quick Open HTML' },
      });
      this.log.info(`Port forwarding stopped for ${port}`);
    } catch (error) {
      this.log.warn(`Could not stop the port forwarding for ${port}: ${String(error)}`);
    }
  }

  /** Ends everything. VS Code waits a moment for this when the extension is turned off. */
  shutdown(): Promise<void> {
    this.dispose();
    return this.enqueue(async () => {
      [...this.sessions.values()].forEach((s) => this.dropSession(s));
      await this.stopIfUnused();
    });
  }

  dispose(): void {
    this.subscriptions.splice(0).forEach((s) => void s.dispose());
  }
}
