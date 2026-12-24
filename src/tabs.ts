import * as vscode from 'vscode';

/**
 * The stable API has no type for integrated browser tabs: their `input` is undefined and the URL is not available.
 * The `Tab` object itself stays the same while the tab stays in its group, so it can be remembered.
 */
export function isPossibleBrowserTab(tab: vscode.Tab | undefined): tab is vscode.Tab {
  return tab !== undefined && tab.input === undefined;
}

export function allTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all.flatMap((group) => group.tabs);
}

export function activeTab(): vscode.Tab | undefined {
  return vscode.window.tabGroups.activeTabGroup.activeTab;
}

/** The browser tab that was just opened or revealed. It is normally known already when the open command returns. */
export async function waitForActiveBrowserTab(timeoutMs = 2000): Promise<vscode.Tab | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const tab = activeTab();
    if (isPossibleBrowserTab(tab)) {
      return tab;
    }
    if (Date.now() >= deadline) {
      return undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
