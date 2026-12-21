import * as realFs from 'node:fs';
import * as realPromises from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { MemoryDisk } from './memory-disk.ts';
import { memoryFs } from './memory-fs.ts';

const memory = new MemoryDisk(join(sep, 'memory-disk', 'home'));
const disk = memory.promises(realPromises);
const sync = memory.sync({ ...realFs });
const at = (...parts: string[]) => join(memory.root, ...parts);

beforeEach(() => memory.reset());

describe('MemoryDisk', () => {
  it('keeps files and folders under its own folder, and refuses as the system does', async () => {
    await disk.mkdir(at('a'));
    await disk.writeFile(at('a', 'f'), 'text');
    expect(await disk.readFile(at('a', 'f'), 'utf8')).toBe('text');
    await expect(disk.readFile(at('a'))).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(disk.writeFile(at('b', 'f'), 'x')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(disk.rmdir(at('a'))).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    await expect(disk.unlink(at('a'))).rejects.toMatchObject({ code: 'EISDIR' });
    await disk.rm(at('a'), { recursive: true });
    expect(sync.existsSync(at('a'))).toBe(false);
    expect(sync.existsSync(at())).toBe(true);
  });

  it('starts empty again at reset, with only its own folder', async () => {
    await disk.writeFile(at('f'), 'x');
    memory.reset();
    expect(sync.existsSync(at('f'))).toBe(false);
    expect(await disk.readdir(at())).toEqual([]);
  });

  it('adds to a file, which it makes with the mode asked for, less the mask', async () => {
    await disk.appendFile(at('log'), 'one\n', { mode: 0o666 });
    await disk.appendFile(at('log'), 'two\n');
    expect(await disk.readFile(at('log'), 'utf8')).toBe('one\ntwo\n');
    expect((await disk.stat(at('log'))).mode & 0o777).toBe(0o644);
    sync.appendFileSync(at('secret'), 'x', { mode: 0o600 });
    sync.appendFileSync(at('secret'), 'y', { mode: 0o644 });
    expect(sync.readFileSync(at('secret'), 'utf8')).toBe('xy');
    expect((await disk.stat(at('secret'))).mode & 0o777).toBe(0o600);
    await disk.appendFile(at('plain'), 'z');
    expect((await disk.stat(at('plain'))).mode & 0o777).toBe(0o644);
  });

  it('makes a second name for a file, and refuses a name that is taken or has no folder', async () => {
    await disk.writeFile(at('mine'), 'pid');
    await disk.link(at('mine'), at('lock'));
    expect(await disk.readFile(at('lock'), 'utf8')).toBe('pid');
    await expect(disk.link(at('mine'), at('lock'))).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(disk.link(at('mine'), at('none', 'lock'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(disk.link(at('none'), at('other'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('shares the bytes, mode and inode of a file between its two names', async () => {
    await disk.writeFile(at('a'), 'one');
    await disk.link(at('a'), at('b'));
    await disk.writeFile(at('a'), 'two');
    expect(await disk.readFile(at('b'), 'utf8')).toBe('two');
    await disk.appendFile(at('b'), '!');
    await disk.chmod(at('b'), 0o600);
    expect(await disk.readFile(at('a'), 'utf8')).toBe('two!');
    const [a, b] = [await disk.stat(at('a')), await disk.stat(at('b'))];
    expect([a.ino, a.mode]).toEqual([b.ino, b.mode]);
    expect(a.mode & 0o777).toBe(0o600);
    await disk.rename(at('a'), at('b'));
    expect(await disk.readdir(at())).toEqual(['a', 'b']);
    await disk.unlink(at('a'));
    expect(await disk.readFile(at('b'), 'utf8')).toBe('two!');
  });

  it('links to the file that a link leads to, and refuses a folder', async () => {
    await disk.writeFile(at('f'), 'one');
    await disk.symlink('f', at('near'));
    await disk.link(at('near'), at('second'));
    expect((await disk.lstat(at('second'))).ino).toBe((await disk.stat(at('f'))).ino);
    await disk.mkdir(at('folder'));
    await expect(disk.link(at('folder'), at('other'))).rejects.toMatchObject({ code: 'EPERM' });
  });

  it('names each temporary folder apart, after the prefix', async () => {
    const made = [await disk.mkdtemp(at('t-')), await disk.mkdtemp(at('t-'))];
    expect(made.map((each) => each.slice(0, -6))).toEqual([at('t-'), at('t-')]);
    expect(new Set(made).size).toBe(2);
    expect(made.map((each) => sync.statSync(each).isDirectory())).toEqual([true, true]);
  });

  it('makes folders by the sync call, one alone or every one on the way', () => {
    sync.mkdirSync(at('a', 'b'), { recursive: true });
    sync.mkdirSync(at('a', 'b'), { recursive: true });
    sync.mkdirSync(at('a', 'c'));
    expect(sync.existsSync(at('a', 'c'))).toBe(true);
    expect(() => sync.mkdirSync(at('a', 'c'))).toThrow(expect.objectContaining({ code: 'EEXIST' }));
    expect(() => sync.mkdirSync(at('none', 'c'))).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });

  it('writes, reads and removes a file by the sync calls', () => {
    sync.writeFileSync(at('f'), 'text', { mode: 0o600 });
    expect(sync.readFileSync(at('f'), 'utf8')).toBe('text');
    expect(sync.readFileSync(at('f'))).toEqual(Buffer.from('text'));
    sync.writeFileSync(at('f'), 'again');
    expect(sync.readFileSync(at('f'), 'utf8')).toBe('again');
    sync.rmSync(at('f'));
    expect(sync.existsSync(at('f'))).toBe(false);
    expect(() => sync.readFileSync(at('f'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('writes a new file through a handle as a stream, with its mode, and refuses one that is there', async () => {
    const handle = await disk.open(at('secret'), 'wx', 0o600);
    await pipeline(
      Readable.from([Buffer.from('half '), Buffer.from('and half')]),
      handle.createWriteStream(),
    );
    expect(await disk.readFile(at('secret'), 'utf8')).toBe('half and half');
    expect((await disk.stat(at('secret'))).mode & 0o777).toBe(0o600);
    await disk.open(at('plain'), 'wx');
    expect((await disk.stat(at('plain'))).mode & 0o777).toBe(0o644);
    await expect(disk.open(at('secret'), 'wx')).rejects.toMatchObject({ code: 'EEXIST' });
    await disk.symlink(at('gone'), at('dangling'));
    await expect(disk.open(at('dangling'), 'wx')).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(disk.open(at('none', 'f'), 'wx')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('drops what a handle writes once its file is gone', async () => {
    const handle = await disk.open(at('partial'), 'wx');
    await disk.rm(at('partial'));
    await pipeline(Readable.from([Buffer.from('lost')]), handle.createWriteStream());
    expect(sync.existsSync(at('partial'))).toBe(false);
  });

  it('opens a file with other flags as the disk in memory does', async () => {
    const handle = await disk.open(at('f'), 'w');
    await handle.writeFile('opened');
    expect(await disk.readFile(at('f'), 'utf8')).toBe('opened');
  });

  it('copies a file from the real disk, and a folder within itself with its links as links', async () => {
    await disk.cp(import.meta.filename, at('copy.ts'));
    const real = await realPromises.readFile(import.meta.filename, 'utf8');
    expect(await disk.readFile(at('copy.ts'), 'utf8')).toBe(real);
    await disk.mkdir(at('project', 'services'), { recursive: true });
    await disk.writeFile(at('project', 'services', 'f'), 'x');
    await disk.symlink(at('project', 'services'), at('project', 'link'));
    await disk.cp(at('project'), at('copy'), { recursive: true });
    expect((await disk.lstat(at('copy', 'link'))).isSymbolicLink()).toBe(true);
    expect(await disk.readFile(at('copy', 'services', 'f'), 'utf8')).toBe('x');
    await expect(disk.cp(at('project'), at('flat'))).rejects.toMatchObject({
      code: 'ERR_FS_EISDIR',
    });
  });

  it('copies a link over a link, and refuses to copy one over a file', async () => {
    await disk.writeFile(at('new'), 'new');
    await disk.symlink(at('new'), at('from'));
    await disk.symlink(at('old'), at('to'));
    await disk.cp(at('from'), at('to'));
    expect(await disk.readlink(at('to'))).toBe(at('new'));
    await disk.writeFile(at('f'), 'kept');
    await expect(disk.cp(at('from'), at('f'))).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await disk.readFile(at('f'), 'utf8')).toBe('kept');
  });

  it('reads a file whole as a Blob, and refuses at once one that is not there', async () => {
    await disk.writeFile(at('f'), 'the dump');
    expect(await (await sync.openAsBlob(at('f'))).text()).toBe('the dump');
    expect(() => sync.openAsBlob(at('none'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('sends a call for anywhere else to the real disk, and fails a call it does not answer', async () => {
    const real = await realPromises.readFile(import.meta.filename, 'utf8');
    expect(await disk.readFile(import.meta.filename, 'utf8')).toBe(real);
    expect(sync.existsSync(import.meta.filename)).toBe(true);
    await expect(disk.mkdtempDisposable(at('t-'))).rejects.toThrow(
      'The memory disk does not answer mkdtempDisposable.',
    );
    expect(() => sync.mkdtempDisposableSync(at('t-'))).toThrow(
      'The memory disk does not answer mkdtempDisposableSync.',
    );
    expect(() => sync.cpSync(import.meta.filename, at('copy.ts'))).toThrow(
      'The memory disk does not answer cpSync.',
    );
  });

  it('copies a file in from the real disk, or within itself, and keeps one that is taken', async () => {
    const real = await realPromises.readFile(import.meta.filename, 'utf8');
    await disk.copyFile(new URL(import.meta.url), at('copy.ts'));
    expect(await disk.readFile(at('copy.ts'), 'utf8')).toBe(real);
    await disk.copyFile(at('copy.ts'), at('again.ts'));
    expect(await disk.readFile(at('again.ts'), 'utf8')).toBe(real);
    await expect(
      disk.copyFile(import.meta.filename, at('copy.ts'), realFs.constants.COPYFILE_EXCL),
    ).rejects.toMatchObject({ code: 'EEXIST' });
  });

  it('copies a file in by the sync call, from the real disk or within itself, and keeps one that is taken', async () => {
    const real = await realPromises.readFile(import.meta.filename, 'utf8');
    sync.copyFileSync(new URL(import.meta.url), at('copy.ts'));
    expect(sync.readFileSync(at('copy.ts'), 'utf8')).toBe(real);
    sync.copyFileSync(at('copy.ts'), at('again.ts'));
    expect(sync.readFileSync(at('again.ts'), 'utf8')).toBe(real);
    expect(() =>
      sync.copyFileSync(import.meta.filename, at('copy.ts'), realFs.constants.COPYFILE_EXCL),
    ).toThrow(expect.objectContaining({ code: 'EEXIST' }));
  });

  it('looks at a path at once, through a link, and refuses one that is not there', async () => {
    await disk.mkdir(at('folder'));
    await disk.writeFile(at('folder', 'f'), 'four');
    await disk.symlink(at('folder'), at('link'));
    expect(sync.realpathSync(at('link', 'f'))).toBe(at('folder', 'f'));
    const stats = sync.statSync(at('link', 'f'));
    expect([stats.isFile(), stats.size]).toEqual([true, 4]);
    expect(sync.statSync(at('link')).isDirectory()).toBe(true);
    expect(sync.readdirSync(at())).toEqual(['folder', 'link']);
    expect(sync.readdirSync(at(), { recursive: true })).toEqual([
      'folder',
      'link',
      'folder/f',
      'link/f',
    ]);
    const [entry] = sync.readdirSync(at('folder'), { withFileTypes: true });
    expect([entry?.name, entry?.isFile()]).toEqual(['f', true]);
    expect(() => sync.statSync(at('none'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    expect(sync.statSync(at('none'), { throwIfNoEntry: false })).toBeUndefined();
    expect(sync.statSync(at('folder'), { throwIfNoEntry: false })?.isDirectory()).toBe(true);
  });

  it('reads a file through a callback, after the call returns, and gives why it cannot', async () => {
    await disk.writeFile(at('f'), 'called back');
    const done = vi.fn<(error: unknown, held?: Buffer | string) => void>();
    sync.readFile(at('f'), 'utf8', done);
    expect(done).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(done).toHaveBeenCalledExactlyOnceWith(null, 'called back');
    const read = promisify(sync.readFile);
    expect(await read(at('f'))).toEqual(Buffer.from('called back'));
    await expect(read(at('none'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('saves a file through a descriptor it opened, and takes the file in place by a rename', () => {
    const descriptor = sync.openSync(at('f.tmp'), 'w');
    sync.writeFileSync(descriptor, 'whole');
    sync.fsyncSync(descriptor);
    sync.closeSync(descriptor);
    sync.renameSync(at('f.tmp'), at('f'));
    expect(sync.readdirSync(at())).toEqual(['f']);
    expect(sync.readFileSync(at('f'), 'utf8')).toBe('whole');
  });

  it('sends a call on a descriptor of the real disk there', () => {
    const descriptor = sync.openSync(import.meta.filename, 'r');
    expect(sync.readFileSync(descriptor)).toEqual(realFs.readFileSync(import.meta.filename));
    sync.closeSync(descriptor);
    expect(() => realFs.fstatSync(descriptor)).toThrow(expect.objectContaining({ code: 'EBADF' }));
  });

  it('follows the flag of writeFileSync, and refuses a write to a closed descriptor', () => {
    sync.writeFileSync(at('f'), 'one', { flag: 'wx' });
    expect(() => sync.writeFileSync(at('f'), 'two', { flag: 'wx' })).toThrow(
      expect.objectContaining({ code: 'EEXIST' }),
    );
    sync.writeFileSync(at('f'), 'two', { flag: 'a' });
    sync.writeFileSync(at('f'), '!', { encoding: 'utf8', flag: 'a' });
    expect(sync.readFileSync(at('f'), 'utf8')).toBe('onetwo!');
    const descriptor = sync.openSync(at('f'), 'a');
    sync.closeSync(descriptor);
    for (const call of [
      () => sync.writeFileSync(descriptor, 'x'),
      () => sync.fsyncSync(descriptor),
      () => sync.closeSync(descriptor),
    ]) {
      expect(call).toThrow(expect.objectContaining({ code: 'EBADF' }));
    }
  });

  it('makes, reads and removes a link by the sync calls, and looks at one that is not there', () => {
    sync.writeFileSync(at('real.txt'), 'one');
    sync.symlinkSync('real.txt', at('near'));
    expect(sync.lstatSync(at('near'))?.isSymbolicLink()).toBe(true);
    expect(sync.readlinkSync(at('near'))).toBe('real.txt');
    expect(sync.lstatSync(at('gone'), { throwIfNoEntry: false })).toBeUndefined();
    expect(() => sync.lstatSync(at('gone'))).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    sync.unlinkSync(at('near'));
    expect(sync.readdirSync(at())).toEqual(['real.txt']);
  });

  it('makes a temporary folder by the sync call, and removes a folder only when it is empty', () => {
    const made = sync.mkdtempSync(at('t-'));
    expect(made.slice(0, -6)).toBe(at('t-'));
    sync.writeFileSync(join(made, 'f'), 'x');
    expect(() => sync.rmdirSync(made)).toThrow(expect.objectContaining({ code: 'ENOTEMPTY' }));
    sync.rmSync(join(made, 'f'));
    sync.rmdirSync(made);
    expect(sync.existsSync(made)).toBe(false);
  });

  it('answers the folders above its own from memory, so a walk up finds no repository there', async () => {
    /** The first folder from `start` up that holds `.git`, as a search for a repository walks. */
    const repository = (start: string): string | undefined => {
      for (let folder = start; ; folder = dirname(folder)) {
        if (sync.existsSync(join(folder, '.git'))) {
          return folder;
        }
        if (folder === dirname(folder)) {
          return undefined;
        }
      }
    };
    expect(repository(at('a'))).toBeUndefined();
    // Each folder above holds only the way down, whatever the real disk holds there.
    expect(sync.readdirSync(sep)).toEqual(['memory-disk']);
    expect(sync.readdirSync(join(sep, 'memory-disk'))).toEqual(['home']);
    expect(await disk.readdir(sep)).toEqual(['memory-disk']);
    expect(sync.statSync(join(sep, '.git'), { throwIfNoEntry: false })).toBeUndefined();
    sync.mkdirSync(at('.git'));
    expect(repository(at('a'))).toBe(at());
  });

  it('goes by a second argument only where the call takes two paths', () => {
    sync.writeFileSync(at('f'), 'x');
    // existsSync takes one path, so a second argument that names the disk's folder is no path.
    expect(Reflect.apply(sync.existsSync, undefined, [import.meta.filename, at('f')])).toBe(true);
  });

  it("hands out the disk's own calls as node:fs's promises", async () => {
    await sync.promises.writeFile(at('f'), 'promised');
    expect(sync.readFileSync(at('f'), 'utf8')).toBe('promised');
  });

  it('closes a handle when its write stream ends or fails, unless autoClose is false', async () => {
    const ended = await disk.open(at('f'), 'w');
    await pipeline(Readable.from([Buffer.from('one')]), ended.createWriteStream());
    await expect(ended.writeFile('two')).rejects.toMatchObject({ code: 'EBADF' });
    const kept = await disk.open(at('f'), 'w');
    await finished(kept.createWriteStream({ autoClose: false }).end('one'));
    await kept.writeFile('two');
    expect(await disk.readFile(at('f'), 'utf8')).toBe('onetwo');
  });

  it('gives an error of a write stream to its reader', async () => {
    await disk.writeFile(at('f'), 'kept');
    const handle = await disk.open(at('f'), 'r');
    await expect(
      pipeline(Readable.from([Buffer.from('lost')]), handle.createWriteStream()),
    ).rejects.toMatchObject({ code: 'EBADF', syscall: 'write' });
    await expect(handle.sync()).rejects.toMatchObject({ code: 'EBADF' });
    expect(await disk.readFile(at('f'), 'utf8')).toBe('kept');
  });
});

/** A `MemoryDisk` that wraps a second disk in memory, in the place of the real one. */
function wrapping() {
  const host = memoryFs();
  // A name in a folder above the made-up one is that disk's, so this is one folder down.
  const from = join(host.folder(), 'host');
  host.mkdir(from);
  // The host disk answers as node's modules do, and memfs types each call more loosely.
  const promises: typeof realPromises = Object(host.calls);
  const fs: typeof realFs = Object(host.syncCalls);
  const wrapped = memory.promises(promises);
  return {
    host,
    from,
    wrapped,
    wrappedSync: memory.sync(fs),
  };
}

const modeOf = (path: string) => sync.statSync(path).mode & 0o7777;

describe('a copy from the real disk into MemoryDisk', () => {
  it('keeps the mode of a file, over one that is there too', async () => {
    const { host, from, wrapped, wrappedSync } = wrapping();
    host.write(`${from}/run`, '#!');
    host.chmod(`${from}/run`, 0o755);
    sync.writeFileSync(at('there'), '', { mode: 0o600 });
    await wrapped.copyFile(`${from}/run`, at('there'));
    await wrapped.cp(`${from}/run`, at('new', 'copied'));
    wrappedSync.copyFileSync(`${from}/run`, at('at-once'));
    const made = ['there', 'new/copied', 'at-once'].map((name) => at(name));
    expect(made.map(modeOf)).toEqual([0o755, 0o755, 0o755]);
    expect(made.map((path) => sync.readFileSync(path, 'utf8'))).toEqual(['#!', '#!', '#!']);
  });

  it('keeps the mode of each new folder, and of one that is there', async () => {
    const { host, from, wrapped } = wrapping();
    host.mkdir(`${from}/d/shut`);
    host.write(`${from}/d/shut/f`, 'one');
    host.chmod(`${from}/d/shut`, 0o500);
    host.chmod(`${from}/d`, 0o700);
    sync.mkdirSync(at('there'));
    await wrapped.cp(`${from}/d`, at('there'), { recursive: true });
    await wrapped.cp(`${from}/d`, at('new'), { recursive: true });
    expect([at('there'), at('new'), at('new', 'shut')].map(modeOf)).toEqual([0o755, 0o700, 0o500]);
    expect(sync.readFileSync(at('new', 'shut', 'f'), 'utf8')).toBe('one');
  });

  it('makes where a relative link leads absolute, and takes the place of a link alone', async () => {
    const { host, from, wrapped } = wrapping();
    host.mkdir(`${from}/d`);
    host.link('../f', `${from}/d/l`);
    sync.symlinkSync('old', at('l'));
    sync.writeFileSync(at('f'), 'kept');
    await wrapped.cp(`${from}/d/l`, at('l'));
    await wrapped.cp(`${from}/d`, at('d'), { recursive: true });
    expect([at('l'), at('d', 'l')].map((path) => sync.readlinkSync(path))).toEqual([
      `${from}/f`,
      `${from}/f`,
    ]);
    await expect(wrapped.cp(`${from}/d/l`, at('f'))).rejects.toMatchObject({ code: 'EEXIST' });
    expect(sync.readFileSync(at('f'), 'utf8')).toBe('kept');
  });

  it('refuses a folder without recursive, as node does', async () => {
    const { from, wrapped } = wrapping();
    await expect(wrapped.cp(from, at('d'))).rejects.toMatchObject({
      code: 'ERR_FS_EISDIR',
      message: `Path is a directory: cp returned EISDIR (${from} is a directory (not copied)) ${from}`,
    });
    expect(sync.existsSync(at('d'))).toBe(false);
  });
});
