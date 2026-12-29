import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '@notes-app/common';
import type { OpenFileRequest } from '@notes-app/common';
import { NodeVaultFS, isIgnoredName } from '@notes-app/vault';
import type { VaultFS } from '@notes-app/vault';
import { isConflictFile, primaryPathForConflict } from '@notes-app/sync';
import { sendToRenderer } from './mainWindow.js';

/** Extensions the desktop counts as text/markdown. Only ".md" files are notes. */
const MARKDOWN = /\.(md|markdown|mkd)$/i;

/** The Markdown file named on a command line (path or file: URL), or null. */
export function fileArgument(argv: string[], cwd: string): string | null {
  for (const arg of argv.slice(1)) {
    if (arg.startsWith('-')) continue;
    let path = arg;
    if (/^file:/i.test(arg)) {
      try {
        path = fileURLToPath(arg);
      } catch {
        continue;
      }
    }
    if (MARKDOWN.test(path)) return resolve(cwd, path);
  }
  return null;
}

/** Whether a scan of the vault would find this note: no hidden, ignored or linked folders. */
export async function isScannedNote(vaultFS: VaultFS, relativePath: string): Promise<boolean> {
  const segments = relativePath.split('/');
  if (!relativePath.endsWith('.md') || isConflictFile(segments.at(-1)!)) return false;
  let dir = '';
  for (const [i, name] of segments.entries()) {
    if (isIgnoredName(name)) return false;
    const entry = (await vaultFS.listDirectory(dir)).find((e) => e.name === name);
    if (!entry || entry.isDirectory !== i < segments.length - 1) return false;
    dir = entry.path;
  }
  return true;
}

/** Path of `file` below `root` with forward slashes, or null if it is not below it. */
function below(root: string, file: string): string | null {
  const path = relative(root, file);
  if (!path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) return null;
  return path.split(sep).join('/');
}

async function pathInVault(root: string, file: string): Promise<string | null> {
  const lexical = below(resolve(root), file);
  if (lexical) return lexical;
  try {
    // The vault or the file may be reached through a symbolic link.
    return below(await realpath(root), await realpath(file));
  } catch {
    return null;
  }
}

/**
 * Decides where a file belongs: the open vault, else the innermost known vault, else its
 * own folder, which the user then has to confirm. Nothing is read into an index here.
 */
export async function resolveOpenFile(
  file: string,
  currentRoot: string | null,
  knownRoots: string[],
): Promise<OpenFileRequest> {
  const reject = (reason: string): OpenFileRequest => ({ kind: 'rejected', file, reason });
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return reject('The file does not exist or cannot be read.');
  if (!file.endsWith('.md')) return reject('Only files ending in ".md" can be opened as notes.');

  const known = [...knownRoots].sort((a, b) => b.length - a.length);
  let target: { vaultPath: string; relativePath: string; needsConfirm: boolean } | null = null;
  for (const root of currentRoot ? [currentRoot, ...known] : known) {
    const relativePath = await pathInVault(root, file);
    if (relativePath === null) continue;
    target = { vaultPath: root, relativePath, needsConfirm: false };
    break;
  }
  target ??= { vaultPath: dirname(file), relativePath: basename(file), needsConfirm: true };

  const vaultFS = new NodeVaultFS(target.vaultPath);
  // A conflict copy is shown through its note, which offers to resolve it.
  if (isConflictFile(basename(file))) {
    target.relativePath = primaryPathForConflict(target.relativePath) ?? target.relativePath;
  }
  if (!(await isScannedNote(vaultFS, target.relativePath).catch(() => false))) {
    return reject(
      `It is not a note of the folder "${target.vaultPath}" (hidden or ignored folder, ` +
        'or a conflict copy without its note).',
    );
  }
  return { kind: 'note', ...target };
}

let pending: string | null = null;

/** Remembers the file for the renderer, which asks for it once it is ready. */
export function requestOpenFile(file: string): void {
  pending = file;
  sendToRenderer(IPC.OPEN_FILE_REQUESTED);
}

export async function takeOpenFileRequest(
  currentRoot: string | null,
  knownRoots: string[],
): Promise<OpenFileRequest | null> {
  const file = pending;
  pending = null;
  return file ? resolveOpenFile(file, currentRoot, knownRoots) : null;
}
