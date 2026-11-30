import * as vscode from 'vscode';
import { contentProvider, init, report } from './env';
import { LogViewProvider, watchRepositories } from './log';
import { registerCommands } from './commands';
import { registerBlame } from './blame';

export async function activate(context: vscode.ExtensionContext) {
  try {
    await init(context);
  } catch (e) {
    return report(e);
  }
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('gitwright.log', new LogViewProvider(), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider('gitwright', contentProvider),
  );
  registerCommands(context);
  registerBlame(context);
  watchRepositories(context);
}

export function deactivate() {}
