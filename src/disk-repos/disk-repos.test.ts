import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as promises from 'node:fs/promises';
import { listFiles, log, resolveRef, status } from 'isomorphic-git';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { commitFiles, initRepo, stage } from './disk-repos.ts';

let folder: string;

/** A new folder for one test, by its real path. */
const newFolder = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `${name}-`)));
const made: string[] = [];

beforeEach(() => {
  folder = newFolder('disk-repo');
  made.push(folder);
});
afterEach(() => {
  for (const each of made.splice(0)) {
    rmSync(each, { recursive: true, force: true });
  }
});

const disk = { promises: { ...promises } };

describe('a repository on the disk', () => {
  it('is made on main, and stages files as they are on the disk', async () => {
    await initRepo(folder);
    writeFileSync(join(folder, 'a.md'), 'one');
    await stage(folder, 'a.md');
    writeFileSync(join(folder, 'b.md'), 'two');
    expect(await listFiles({ fs: disk, dir: folder })).toEqual(['a.md']);
    expect(await status({ fs: disk, dir: folder, filepath: 'a.md' })).toBe('added');
  });

  it('commits files it writes, and gives the commit', async () => {
    await initRepo(folder);
    const id = await commitFiles(folder, { 'docs/a.md': 'one' }, 'adds a page');
    expect(readFileSync(join(folder, 'docs/a.md'), 'utf8')).toBe('one');
    expect(await resolveRef({ fs: disk, dir: folder, ref: 'main' })).toBe(id);
  });

  it('makes a bare repository, and commits to it from a worktree of the test', async () => {
    const bare = join(folder, 'public.git');
    await initRepo(bare, true);
    const worktree = newFolder('disk-worktree');
    made.push(worktree);
    const id = await commitFiles(worktree, { 'a.md': 'one' }, 'first', bare);
    const [first] = await log({ fs: disk, gitdir: bare, ref: 'main' });
    expect(first).toMatchObject({ oid: id, commit: { message: 'first\n' } });
  });
});
