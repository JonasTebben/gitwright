# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Set up

```sh
git clone https://github.com/JonasTebben/gitwright.git
cd gitwright
npm install
code .
```

Press <kbd>F5</kbd> to start an Extension Development Host with your changes. For a live rebuild, run the `watch` and `watch:webview` tasks (**Terminal → Run Task…**), then reload the development window after each change.

## Project layout

| Path | What's there |
| --- | --- |
| `src/git.ts` | Everything that runs Git: log parsing, refs, history rewriting. No VS Code imports, so it's tested directly. |
| `src/graph.ts` | Lane layout for the commit graph. |
| `src/commands.ts` | Every command. Context-menu commands get the `data-vscode-context` object of the clicked element. |
| `src/log.ts`, `src/rebase.ts` | Host side of the two webviews. |
| `src/blame.ts` | Blame annotations. |
| `webview/` | UI code that runs inside the webviews (plain TypeScript and DOM, no framework). |
| `media/style.css` | Styles for both webviews. Use VS Code theme variables, never fixed colors. |
| `test/` | Tests, run with Node's built-in test runner. |

## Guidelines

- Keep it dependency-free at runtime.
- Never pass user input to Git where it could be read as an option: validate hashes, and put `--end-of-options` or `--` before revisions and paths.
- Anything that rewrites history must refuse when another operation is in progress, keep uncommitted work, and offer Undo.
- New context-menu commands need an entry in `package.json` (`commands`, `menus.webview/context` and a `commandPalette` entry with `"when": "false"` if they need a selection). `npm test` checks that everything matches.
- Add a test in `test/git.test.ts` for new Git behaviour.
- Run `npm test` before opening a pull request.

## Commit messages

Short imperative subject (“Add …”, “Fix …”), a blank line, then the why if it isn't obvious.
