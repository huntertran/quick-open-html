import { defineConfig } from '@vscode/test-cli';

const { VSCODE_TEST_VERSION, VSCODE_TEST_PATH, VSCODE_TEST_USER_DATA } = process.env;

export default defineConfig({
  version: VSCODE_TEST_VERSION || 'stable',
  files: 'out/test/integration/**/*.test.js',
  workspaceFolder: './test/fixtures/site',
  mocha: { ui: 'bdd', timeout: 40000 },
  // Unpacking VS Code on a Windows drive (/mnt/...) fails, so there a copy on the Linux disk has to be named.
  ...(VSCODE_TEST_PATH ? { useInstallation: { fromPath: VSCODE_TEST_PATH } } : {}),
  // Separate folders let several test runs go at the same time.
  ...(VSCODE_TEST_USER_DATA ? { launchArgs: [`--user-data-dir=${VSCODE_TEST_USER_DATA}`] } : {}),
});
