import type { Event, Uri } from 'vscode';

// The subset of the built-in Git extension API (`vscode.git`, version 1) that Gitwright uses.
// Network operations go through it so VS Code's credential prompts keep working.
export interface GitExtension { getAPI(version: 1): API }

export interface API {
  readonly git: { readonly path: string };
  readonly repositories: Repository[];
  readonly onDidOpenRepository: Event<Repository>;
  readonly onDidCloseRepository: Event<Repository>;
  getRepository(uri: Uri): Repository | null;
}

export interface Repository {
  readonly rootUri: Uri;
  readonly state: { readonly onDidChange: Event<void> };
  fetch(options?: { remote?: string; ref?: string; all?: boolean; prune?: boolean }): Promise<void>;
  pull(): Promise<void>;
  push(remote?: string, branch?: string, setUpstream?: boolean, force?: ForcePushMode): Promise<void>;
}

export const enum ForcePushMode { Force, ForceWithLease }
