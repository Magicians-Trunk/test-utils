/**
 * git repositories for tests, made with isomorphic-git on a disk in memory, so no test starts git
 * or waits on a real disk. A test file makes its disk with `memoryFs()` (see `memory-fs.ts`),
 * answers `node:fs/promises` from it, and takes these helpers for it. Each test makes its
 * repositories in a folder of its own on that disk.
 *
 * @module memory-repos
 */
import { dirname, join } from 'node:path';
import { add, commit, indexPack, init, packObjects, setConfig, writeRef } from 'isomorphic-git';
import type { MemoryFs } from '../memory-fs/memory-fs.ts';

/** Who makes each test commit, and when: always the same, so a commit's id is too. */
export const TEST_AUTHOR = {
  name: 'Test',
  email: 'test@example.com',
  timestamp: 1_700_000_000,
  timezoneOffset: 0,
};

/**
 * Packs every loose object of `repo` on `memory` into one pack with its index, as `git gc` does,
 * and takes the loose ones away, so that every read goes to the pack.
 */
async function packAll(memory: MemoryFs, repo: string): Promise<void> {
  const fs = { promises: memory.calls };
  const gitdir = join(repo, '.git');
  const objects = join(gitdir, 'objects');
  const folders = memory.names(objects).filter((name) => /^[\da-f]{2}$/.test(name));
  const oids = folders.flatMap((folder) =>
    memory.names(join(objects, folder)).map((rest) => `${folder}${rest}`),
  );
  const { filename } = await packObjects({ fs, dir: repo, oids, write: true });
  await indexPack({ fs, dir: gitdir, gitdir, filepath: `objects/pack/${filename}` });
  for (const folder of folders) {
    await memory.calls.rm(join(objects, folder), { recursive: true });
  }
}

/** The helpers that make git repositories on one disk in memory, with isomorphic-git. */
export interface MemoryRepos {
  /** The disk as isomorphic-git takes it, as its `fs`. */
  fs: { promises: MemoryFs['calls'] };
  /** Writes `text` to `file` under `where`, and makes its folders. */
  write: (where: string, file: string, text: string) => void;
  /** Commits what `files` hold in `repo`, on the branch checked out, and gives the commit's id. */
  commitFiles: (
    repo: string,
    files: Readonly<Record<string, string>>,
    message?: string,
  ) => Promise<string>;
  /**
   * A new repository on main in a folder of its own, whose first commit has `files`, with `config`
   * in its own git config.
   */
  memoryRepo: (
    files?: Readonly<Record<string, string>>,
    config?: Readonly<Record<string, string>>,
  ) => Promise<string>;
  /**
   * A linked worktree of `repo`, as `git worktree add` makes one, on a new branch `branch` at
   * `head`: a folder whose `.git` file names its own git folder in `repo`'s, which names `repo`'s
   * git folder as the one they share. It has `repo`'s index.
   */
  linkedWorktree: (repo: string, branch: string, head: string) => Promise<string>;
  /**
   * A folder inside `repo` that git takes for no repository: its `.git` names no git folder, so
   * git looks no further up.
   */
  outsideRepo: (repo: string) => string;
  /** Packs every loose object of `repo` into one pack, and takes the loose ones away. */
  packRepo: (repo: string) => Promise<void>;
}

/** The helpers that make repositories on `memory`, and the disk as isomorphic-git takes it. */
export function memoryRepos(memory: MemoryFs): MemoryRepos {
  const fs: MemoryRepos['fs'] = { promises: memory.calls };

  function write(where: string, file: string, text: string): void {
    memory.mkdir(dirname(join(where, file)));
    memory.write(join(where, file), text);
  }

  async function commitFiles(
    repo: string,
    files: Readonly<Record<string, string>>,
    message = `changes ${Object.keys(files).join(', ')}`,
  ): Promise<string> {
    for (const [file, text] of Object.entries(files)) {
      write(repo, file, text);
      await add({ fs, dir: repo, filepath: file });
    }
    return commit({ fs, dir: repo, message, author: TEST_AUTHOR });
  }

  async function memoryRepo(
    files: Readonly<Record<string, string>> = { 'code.ts': 'one\n' },
    config: Readonly<Record<string, string>> = {},
  ): Promise<string> {
    const repo = join(memory.folder(), 'repo');
    memory.mkdir(repo);
    await init({ fs, dir: repo, defaultBranch: 'main' });
    for (const [path, value] of Object.entries(config)) {
      await setConfig({ fs, dir: repo, path, value });
    }
    await commitFiles(repo, files, 'one');
    return repo;
  }

  async function linkedWorktree(repo: string, branch: string, head: string): Promise<string> {
    const worktree = join(dirname(repo), branch);
    const own = join(repo, '.git', 'worktrees', branch);
    memory.mkdir(own);
    memory.mkdir(worktree);
    memory.write(join(own, 'HEAD'), `ref: refs/heads/${branch}\n`);
    memory.write(join(own, 'commondir'), '../..\n');
    memory.write(join(own, 'gitdir'), `${join(worktree, '.git')}\n`);
    memory.write(join(own, 'index'), await memory.calls.readFile(join(repo, '.git', 'index')));
    memory.write(join(worktree, '.git'), `gitdir: ${own}\n`);
    await writeRef({ fs, dir: repo, ref: `refs/heads/${branch}`, value: head });
    return worktree;
  }

  function outsideRepo(repo: string): string {
    const folder = join(repo, 'no-repo');
    write(folder, '.git', 'gitdir: no-such-git-folder\n');
    return folder;
  }

  const packRepo = (repo: string) => packAll(memory, repo);

  return { fs, write, commitFiles, memoryRepo, linkedWorktree, outsideRepo, packRepo };
}
