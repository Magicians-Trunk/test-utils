import { join } from 'node:path';
import { getConfig, log, readBlob, resolveRef } from 'isomorphic-git';
import { describe, expect, it } from 'vite-plus/test';
import { memoryFs } from '../memory-fs/memory-fs.ts';
import { memoryRepos, TEST_AUTHOR } from './memory-repos.ts';

const memory = memoryFs();
const { fs, write, commitFiles, memoryRepo, linkedWorktree, outsideRepo, packRepo } =
  memoryRepos(memory);

/** What `file` holds at the head of `repo`. */
async function committed(repo: string, file: string): Promise<string> {
  const oid = await resolveRef({ fs, dir: repo, ref: 'HEAD' });
  const { blob } = await readBlob({ fs, dir: repo, oid, filepath: file });
  return new TextDecoder().decode(blob);
}

describe('memoryRepo()', () => {
  it('makes a repository on main whose first commit holds code.ts, by the test author', async () => {
    const repo = await memoryRepo();
    const [first] = await log({ fs, dir: repo });
    expect(first?.commit.message).toBe('one\n');
    expect(first?.commit.author).toEqual(TEST_AUTHOR);
    expect(await committed(repo, 'code.ts')).toBe('one\n');
    expect(memory.text(join(repo, '.git', 'HEAD'))).toBe('ref: refs/heads/main\n');
  });

  it('commits the files given, and sets the config given, each in a folder of its own', async () => {
    const one = await memoryRepo({ 'docs/page.md': 'page\n' }, { 'user.name': 'Test' });
    const two = await memoryRepo();
    expect(one).not.toBe(two);
    expect(await committed(one, 'docs/page.md')).toBe('page\n');
    expect(await getConfig({ fs, dir: one, path: 'user.name' })).toBe('Test');
  });
});

describe('commitFiles()', () => {
  it('commits files on the branch checked out, with a message that names them', async () => {
    const repo = await memoryRepo();
    const oid = await commitFiles(repo, { 'code.ts': 'two\n', 'more.ts': 'more\n' });
    expect(await resolveRef({ fs, dir: repo, ref: 'main' })).toBe(oid);
    const [last] = await log({ fs, dir: repo, depth: 1 });
    expect(last?.commit.message).toBe('changes code.ts, more.ts\n');
    expect(await committed(repo, 'more.ts')).toBe('more\n');
  });

  it('takes a message of its own', async () => {
    const repo = await memoryRepo();
    await commitFiles(repo, { 'code.ts': 'two\n' }, 'two');
    const [last] = await log({ fs, dir: repo, depth: 1 });
    expect(last?.commit.message).toBe('two\n');
  });
});

describe('write()', () => {
  it('writes a file and makes its folders', () => {
    const where = memory.folder();
    write(where, 'a/b/c.txt', 'text');
    expect(memory.text(join(where, 'a', 'b', 'c.txt'))).toBe('text');
  });
});

describe('linkedWorktree()', () => {
  it("makes a worktree on a new branch at a commit, which shares the repository's git folder", async () => {
    const repo = await memoryRepo();
    const head = await resolveRef({ fs, dir: repo, ref: 'HEAD' });
    const worktree = await linkedWorktree(repo, 'feature', head);
    const own = join(repo, '.git', 'worktrees', 'feature');
    expect(memory.text(join(worktree, '.git'))).toBe(`gitdir: ${own}\n`);
    expect(memory.text(join(own, 'HEAD'))).toBe('ref: refs/heads/feature\n');
    expect(memory.text(join(own, 'commondir'))).toBe('../..\n');
    expect(await memory.calls.readFile(join(own, 'index'))).toEqual(
      await memory.calls.readFile(join(repo, '.git', 'index')),
    );
    expect(await resolveRef({ fs, dir: repo, ref: 'feature' })).toBe(head);
  });
});

describe('outsideRepo()', () => {
  it('makes a folder in the repository whose .git names no git folder', async () => {
    const repo = await memoryRepo();
    const folder = outsideRepo(repo);
    expect(memory.text(join(folder, '.git'))).toBe('gitdir: no-such-git-folder\n');
  });
});

describe('packRepo()', () => {
  it('packs every loose object, so each read goes to the pack', async () => {
    const repo = await memoryRepo();
    await packRepo(repo);
    const objects = join(repo, '.git', 'objects');
    expect(memory.names(objects).toSorted()).toEqual(['info', 'pack']);
    expect(memory.names(join(objects, 'pack'))).toEqual(
      expect.arrayContaining([expect.stringMatching(/\.pack$/), expect.stringMatching(/\.idx$/)]),
    );
    expect(await committed(repo, 'code.ts')).toBe('one\n');
  });
});
