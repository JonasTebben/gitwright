// Blame annotations in front of each line, tinted by age, with hover links into the log.
import * as vscode from 'vscode';
import { parseBlame, short } from './git';
import { api, gitFor, rel } from './env';

const deco = vscode.window.createTextEditorDecorationType({ rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed });
const shown = new Set<string>();
const WIDTH = 26;

const mdEscape = (s: string) => s.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, '\\$&');
const link = (cmd: string, args: unknown[]) => `command:gitwright.${cmd}?${encodeURIComponent(JSON.stringify(args))}`;

function clear(uri: string) {
  if (!shown.delete(uri)) return;
  for (const e of vscode.window.visibleTextEditors) if (e.document.uri.toString() === uri) e.setDecorations(deco, []);
}

export async function toggleBlame(editor: vscode.TextEditor | undefined) {
  if (!editor) throw new Error('Open a file to annotate it.');
  const key = editor.document.uri.toString();
  if (shown.has(key)) return clear(key);
  const repo = editor.document.uri.scheme === 'file' ? api.getRepository(editor.document.uri) : null;
  if (!repo) throw new Error('This file isn\'t in a Git repository.');
  const root = repo.rootUri.fsPath, file = rel(root, editor.document.uri.fsPath);
  const lines = parseBlame(await gitFor(root).run(['blame', '--porcelain', '--contents', '-', '--', file], { input: editor.document.getText() }));
  const times = lines.filter(l => !/^0+$/.test(l.h)).map(l => l.t);
  const min = times.reduce((a, b) => Math.min(a, b), Infinity), max = times.reduce((a, b) => Math.max(a, b), -Infinity);
  const day = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  editor.setDecorations(deco, lines.map((l, i) => {
    const local = /^0+$/.test(l.h);
    let text = local ? 'Not committed yet' : `${day.format(l.t * 1000)}  ${l.a}`;
    if (text.length > WIDTH) text = text.slice(0, WIDTH - 1) + '…';
    const age = local || max === min ? 1 : (l.t - min) / (max - min);
    const hover = new vscode.MarkdownString(local ? 'Not committed yet' :
      `**${mdEscape(l.s)}**\n\n${mdEscape(l.a)}, ${full.format(l.t * 1000)} · \`${short(l.h)}\`\n\n[Show in Git Log](${link('revealCommit', [root, l.h])}) · [Show Diff](${link('blameDiff', [root, l.h, file])})`);
    hover.isTrusted = { enabledCommands: ['gitwright.revealCommit', 'gitwright.blameDiff'] };
    return {
      range: new vscode.Range(i, 0, i, 0),
      hoverMessage: hover,
      renderOptions: {
        before: {
          contentText: text.padEnd(WIDTH, ' '),
          color: new vscode.ThemeColor(local ? 'gitDecoration.modifiedResourceForeground' : 'editorLineNumber.foreground'),
          backgroundColor: `rgba(56, 139, 253, ${(0.04 + 0.26 * age).toFixed(2)})`,
          margin: '0 1em 0 0',
        },
      },
    };
  }));
  shown.add(key);
}

export function registerBlame(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    deco,
    // Line numbers shift on edits, so stale annotations are removed rather than shown wrong.
    vscode.workspace.onDidChangeTextDocument(e => e.contentChanges.length && clear(e.document.uri.toString())),
    vscode.window.onDidChangeVisibleTextEditors(eds => {
      const visible = new Set(eds.map(e => e.document.uri.toString()));
      for (const k of [...shown]) if (!visible.has(k)) shown.delete(k);
    }),
  );
}
