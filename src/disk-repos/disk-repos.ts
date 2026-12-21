/**
 * git repositories on the disk that `node:fs/promises` is, made with isomorphic-git, for the tests
 * of code that reads whole folders from the disk. A test file that puts a disk in memory in the
 * place of `node:fs/promises` has them in memory. No test starts git.
 *
 * @module disk-repos
 */
import * as promises from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { add, commit, init } from 'isomorphic-git';
import { TEST_AUTHOR } from '../memory-repos/memory-repos.ts';

/**
 * The disk that `node:fs/promises` is, as isomorphic-git takes it: a plain object, as isomorphic-git
 * looks for properties on it that the module itself does not have.
 */
const disk = { promises: { ...promises } };

/**
 * Makes `folder` a new git repository on main, with nothing staged. A bare one has no worktree,
 * and `folder` is its git folder.
 */
export const initRepo = (folder: string, bare = false): Promise<void> =>
  bare
    ? init({ fs: disk, gitdir: folder, bare, defaultBranch: 'main' })
    : init({ fs: disk, dir: folder, defaultBranch: 'main' });

/** Stages `files`, from the top of the repository at `folder`, as they are on the disk now. */
export async function stage(folder: string, ...files: string[]): Promise<void> {
  for (const filepath of files) {
    await add({ fs: disk, dir: folder, filepath });
  }
}

/**
 * Writes `files` into the worktree `folder`, each by its path from the top, stages them and
 * commits what is staged on the branch checked out. Gives the commit's id. The git folder is
 * `gitdir`, which can be a bare repository's, when the worktree is a folder of the test's own.
 */
export async function commitFiles(
  folder: string,
  files: Readonly<Record<string, string>>,
  message: string,
  gitdir = join(folder, '.git'),
): Promise<string> {
  for (const [file, text] of Object.entries(files)) {
    await promises.mkdir(dirname(join(folder, file)), { recursive: true });
    await promises.writeFile(join(folder, file), text);
    await add({ fs: disk, dir: folder, gitdir, filepath: file });
  }
  return commit({ fs: disk, dir: folder, gitdir, message, author: TEST_AUTHOR });
}
