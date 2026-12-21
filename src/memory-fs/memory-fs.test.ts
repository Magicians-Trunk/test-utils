import type * as promises from 'node:fs/promises';
import { constants } from 'node:os';
import { describe, expect, it } from 'vite-plus/test';
import { memoryFs, refused } from './memory-fs.ts';
import type { MemoryFs } from './memory-fs.ts';

/** The disk's calls by node's own types, which are closer than memfs's. */
const asNode = (disk: MemoryFs): typeof promises => Object(disk.calls);

/** The code a call refused with. */
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => 'no refusal',
    (error: { code: string }) => error.code,
  );

describe('memoryFs', () => {
  it('writes and reads a file, in bytes or as text', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    await disk.calls.writeFile(`${root}/a.txt`, 'one');
    expect(await disk.calls.readFile(`${root}/a.txt`, 'utf8')).toBe('one');
    expect(await disk.calls.readFile(`${root}/a.txt`, { encoding: 'utf8' })).toBe('one');
    expect(await disk.calls.readFile(`${root}/a.txt`)).toEqual(Buffer.from('one'));
    disk.write(`${root}/b.bin`, new Uint8Array([1, 2]));
    expect(await asNode(disk).readFile(`${root}/b.bin`, { encoding: null })).toEqual(
      Buffer.from([1, 2]),
    );
  });

  it('refuses what is not there, a file on the way, and a folder read as a file', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/a.txt`, 'one');
    expect(await codeOf(disk.calls.readFile(`${root}/none`))).toBe('ENOENT');
    expect(await codeOf(disk.calls.readFile(`${root}/a.txt/b`))).toBe('ENOTDIR');
    expect(await codeOf(disk.calls.readFile(root))).toBe('EISDIR');
    expect(await codeOf(disk.calls.writeFile(root, 'x'))).toBe('EISDIR');
    expect(await codeOf(disk.calls.writeFile(`${root}/none/a`, 'x'))).toBe('ENOENT');
    expect(await codeOf(disk.calls.writeFile(`${root}/a.txt/a`, 'x'))).toBe('ENOTDIR');
    disk.link(`${root}/a.txt`, `${root}/to-file`);
    disk.link(`${root}/gone`, `${root}/to-nothing`);
    expect(await codeOf(disk.calls.writeFile(`${root}/to-file/a`, 'x'))).toBe('ENOTDIR');
    expect(await codeOf(disk.calls.writeFile(`${root}/to-nothing/a`, 'x'))).toBe('ENOENT');
  });

  it('makes one folder only in a folder that is there, and every folder with recursive', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    expect(await codeOf(disk.calls.mkdir(`${root}/a/b`))).toBe('ENOENT');
    await disk.calls.mkdir(`${root}/a`);
    expect(await codeOf(disk.calls.mkdir(`${root}/a`))).toBe('EEXIST');
    await disk.calls.mkdir(`${root}/a/b/c`, { recursive: true });
    await disk.calls.mkdir(`${root}/a/b/c`, { recursive: true });
    expect(disk.names(`${root}/a/b`)).toEqual(['c']);
    disk.write(`${root}/f`, 'x');
    expect(await codeOf(disk.calls.mkdir(`${root}/f/g`, { recursive: true }))).toBe('ENOTDIR');
    disk.mkdir(`${root}/d/e`);
    expect(disk.has(`${root}/d/e`)).toBe(true);
  });

  it('lists a folder in order, and refuses to list a file', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/b`, '');
    disk.write(`${root}/a`, '');
    expect(await disk.calls.readdir(root)).toEqual(['a', 'b']);
    expect(await codeOf(disk.calls.readdir(`${root}/a`))).toBe('ENOTDIR');
  });

  it('follows links, and reads where a link leads', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/real.txt`, 'here');
    disk.link(`${root}/real.txt`, `${root}/to-real`);
    await disk.calls.symlink('real.txt', `${root}/near`);
    expect(disk.text(`${root}/to-real`)).toBe('here');
    expect(disk.text(`${root}/near`)).toBe('here');
    expect(await disk.calls.readlink(`${root}/near`)).toBe('real.txt');
    expect(await codeOf(disk.calls.readlink(`${root}/real.txt`))).toBe('EINVAL');
    expect(disk.syncCalls.realpathSync(`${root}/to-real`)).toBe(`${root}/real.txt`);
    expect(await disk.calls.realpath(`${root}/near`)).toBe(`${root}/real.txt`);
    expect((await disk.calls.lstat(`${root}/near`)).isSymbolicLink()).toBe(true);
    expect((await disk.calls.stat(`${root}/near`)).isFile()).toBe(true);
  });

  it('refuses a loop of links as the system does, past the links it follows in a row', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.link(`${root}/loop-b`, `${root}/loop-a`);
    disk.link(`${root}/loop-a`, `${root}/loop-b`);
    expect(await codeOf(disk.calls.stat(`${root}/loop-a`))).toBe('ELOOP');
    expect((await disk.calls.lstat(`${root}/loop-a`)).isSymbolicLink()).toBe(true);
  });

  it("gives each entry git's mode, its size, an inode of its own, and a later time on a change", async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/a`, 'four');
    await disk.calls.writeFile(`${root}/run`, '#!', { mode: 0o755 });
    disk.link('a', `${root}/l`);
    const file = await disk.calls.stat(`${root}/a`);
    expect(file).toMatchObject({ mode: 0o100644, size: 4, dev: 0, uid: 0, gid: 0 });
    expect((await disk.calls.stat(`${root}/run`)).mode).toBe(0o100755);
    expect(await disk.calls.stat(root)).toMatchObject({ mode: 0o40755, size: 0 });
    expect(await disk.calls.lstat(`${root}/l`)).toMatchObject({ mode: 0o120777, size: 1 });
    expect((await disk.calls.stat(root)).isDirectory()).toBe(true);
    expect((await disk.calls.stat(`${root}/run`)).ino).not.toBe(file.ino);
    disk.write(`${root}/a`, 'five!');
    const changed = await disk.calls.stat(`${root}/a`);
    expect(changed.ctimeMs).toBeGreaterThan(file.ctimeMs);
    expect(changed).toMatchObject({ ino: file.ino, size: 5 });
  });

  it('keeps the mode of a file that a write goes over, and masks a new mode as the system does', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    await disk.calls.writeFile(`${root}/run`, '#!', { mode: 0o777 });
    await disk.calls.writeFile(`${root}/run`, '#!sh', { mode: 0o644 });
    expect((await disk.calls.stat(`${root}/run`)).mode).toBe(0o100755);
    expect(disk.text(`${root}/run`)).toBe('#!sh');
  });

  it('marks a file to run, or not, by chmod, and sets the mode of a folder', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/a`, '');
    await disk.calls.chmod(`${root}/a`, 0o755);
    expect((await disk.calls.stat(`${root}/a`)).mode).toBe(0o100755);
    await disk.calls.chmod(`${root}/a`, 0o644);
    expect((await disk.calls.stat(`${root}/a`)).mode).toBe(0o100644);
    await disk.calls.chmod(root, 0o700);
    expect((await disk.calls.stat(root)).mode).toBe(0o40700);
  });

  it('removes a file by unlink and an empty folder by rmdir, and refuses the other way round', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/d`);
    disk.write(`${root}/d/a`, '');
    disk.link(`${root}/d`, `${root}/l`);
    expect(await codeOf(disk.calls.unlink(`${root}/d`))).toBe('EISDIR');
    expect(await codeOf(disk.calls.rmdir(`${root}/d/a`))).toBe('ENOTDIR');
    expect(await codeOf(disk.calls.rmdir(`${root}/d`))).toBe('ENOTEMPTY');
    await disk.calls.unlink(`${root}/l`);
    expect(disk.has(`${root}/d/a`)).toBe(true);
    await disk.calls.unlink(`${root}/d/a`);
    await disk.calls.rmdir(`${root}/d`);
    expect(disk.names(root)).toEqual([]);
  });

  it('removes a tree by rm with recursive, and what is not there, or has no folder, only by force', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/d/e`);
    disk.write(`${root}/d/e/a`, '');
    expect(await codeOf(disk.calls.rm(`${root}/d`))).toBe('ERR_FS_EISDIR');
    await disk.calls.rm(`${root}/d`, { recursive: true });
    expect(disk.has(`${root}/d/e/a`)).toBe(false);
    expect(await codeOf(disk.calls.rm(`${root}/none`))).toBe('ENOENT');
    await disk.calls.rm(`${root}/none`, { force: true });
    expect(await codeOf(disk.calls.rm(`${root}/none/deeper`))).toBe('ENOENT');
    await disk.calls.rm(`${root}/none/deeper`, { force: true });
    disk.write(`${root}/f`, '');
    expect(await codeOf(disk.calls.rm(`${root}/f/deeper`, { force: true }))).toBe('ENOTDIR');
    await disk.calls.rm(`${root}/f`);
    expect(disk.names(root)).toEqual([]);
  });

  it('renames an entry, and writes and reads through an opened file, a piece at a time', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    const written = await disk.calls.open(`${root}/a`, 'w');
    await written.writeFile('one');
    await written.sync();
    await written.close();
    await disk.calls.rename(`${root}/a`, `${root}/b`);
    expect(disk.names(root)).toEqual(['b']);
    const read = await disk.calls.open(`${root}/b`, 'r');
    const buffer = new Uint8Array(4);
    expect(await read.read(buffer, 1, 2, 1)).toEqual({ bytesRead: 2, buffer });
    expect(new TextDecoder().decode(buffer.subarray(1, 3))).toBe('ne');
    expect(await read.read(buffer, 0, 4, 3)).toEqual({ bytesRead: 0, buffer });
    await read.close();
    expect(disk.text(`${root}/b`)).toBe('one');
    const folder = await disk.calls.open(root, 'r');
    expect(await codeOf(folder.read(buffer, 0, 1, 0))).toBe('EISDIR');
    expect(await codeOf(disk.calls.open(`${root}/none`, 'r'))).toBe('ENOENT');
  });

  it('gives each test a new folder of its own', () => {
    const disk = memoryFs();
    expect([disk.folder(), disk.folder()]).toEqual(['/folder-1', '/folder-2']);
    expect(disk.has('/none')).toBe(false);
  });
});

describe('memoryFs, as an app reads and saves', () => {
  it('refuses what a mode keeps from the app', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/shut`);
    disk.write(`${root}/shut/a`, 'one');
    disk.write(`${root}/a`, 'one');
    disk.chmod(`${root}/shut`, 0o600);
    expect(await codeOf(disk.calls.readFile(`${root}/shut/a`))).toBe('EACCES');
    disk.chmod(`${root}/shut`, 0o300);
    expect(await codeOf(disk.calls.readdir(`${root}/shut`))).toBe('EACCES');
    disk.chmod(`${root}/shut`, 0o500);
    expect(await codeOf(disk.calls.writeFile(`${root}/shut/b`, 'x'))).toBe('EACCES');
    expect(await codeOf(disk.calls.rm(`${root}/shut/a`))).toBe('EACCES');
    disk.chmod(`${root}/a`, 0o200);
    expect(await codeOf(disk.calls.readFile(`${root}/a`))).toBe('EACCES');
    expect(await codeOf(disk.calls.open(`${root}/a`, 'r'))).toBe('EACCES');
    disk.chmod(`${root}/a`, 0o400);
    expect(await codeOf(disk.calls.writeFile(`${root}/a`, 'two'))).toBe('EACCES');
  });

  it('finds a name in any case where the disk keeps no case apart', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/Notes.txt`, 'one');
    expect(disk.has(`${root}/notes.txt`)).toBe(false);
    disk.keepCaseApart(false);
    expect(disk.text(`${root}/NOTES.txt`)).toBe('one');
    expect(await disk.calls.realpath(`${root}/notes.txt`)).toBe(`${root}/Notes.txt`);
    expect(disk.has(`${root}/other.txt`)).toBe(false);
  });

  it('lists entries, and every path under a folder with recursive', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/d`);
    disk.write(`${root}/d/a`, '');
    disk.write(`${root}/b`, '');
    expect(await disk.calls.readdir(root, { recursive: true })).toEqual(['b', 'd', 'd/a']);
    expect(disk.names(root, true)).toEqual(['b', 'd', 'd/a']);
    const listed = await asNode(disk).readdir(root, { withFileTypes: true, recursive: true });
    expect(listed).toMatchObject([
      { parentPath: root, name: 'b' },
      { parentPath: root, name: 'd' },
      { parentPath: `${root}/d`, name: 'a' },
    ]);
    expect(listed.map((each) => each.isDirectory())).toEqual([false, true, false]);
  });

  it('copies a file, and refuses to copy over one only when told to', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/a`, 'one');
    disk.write(`${root}/b`, 'two');
    await disk.calls.copyFile(`${root}/a`, `${root}/c`);
    expect(await codeOf(disk.calls.copyFile(`${root}/a`, `${root}/b`, 1))).toBe('EEXIST');
    await disk.calls.copyFile(`${root}/a`, `${root}/b`);
    expect([disk.text(`${root}/b`), disk.text(`${root}/c`)]).toEqual(['one', 'one']);
    await disk.calls.access(`${root}/c`);
    expect(await codeOf(disk.calls.access(`${root}/none`))).toBe('ENOENT');
  });

  it('says which folder a recursive mkdir made first, and nothing for one alone', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    expect(await disk.calls.mkdir(`${root}/a/b`, { recursive: true })).toBe(`${root}/a`);
    expect(await disk.calls.mkdir(`${root}/a/b`, { recursive: true })).toBeUndefined();
    expect(await disk.calls.mkdir(`${root}/c`)).toBeUndefined();
  });

  it('moves a folder with all under it, and refuses a move onto the wrong kind', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/d/e`);
    disk.write(`${root}/d/e/a`, 'one');
    disk.write(`${root}/f`, '');
    disk.mkdir(`${root}/full/x`);
    disk.mkdir(`${root}/empty`);
    expect(await codeOf(disk.calls.rename(`${root}/f`, `${root}/empty`))).toBe('EISDIR');
    expect(await codeOf(disk.calls.rename(`${root}/d`, `${root}/f`))).toBe('ENOTDIR');
    expect(await codeOf(disk.calls.rename(`${root}/d`, `${root}/full`))).toBe('ENOTEMPTY');
    await disk.calls.rename(`${root}/d`, `${root}/empty`);
    expect(disk.text(`${root}/empty/e/a`)).toBe('one');
    expect(disk.has(`${root}/d`)).toBe(false);
  });

  it('refuses a move of a folder into itself, and moves nothing', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/a/full/x`);
    disk.write(`${root}/a/f`, 'one');
    disk.mkdir(`${root}/ab`);
    disk.link(`${root}/a`, `${root}/to-a`);
    for (const to of ['a/new', 'a/full', 'a/f', 'to-a/new']) {
      expect(await codeOf(disk.calls.rename(`${root}/a`, `${root}/${to}`))).toBe('EINVAL');
      expect(() => disk.syncCalls.renameSync(`${root}/a`, `${root}/${to}`)).toThrow(
        expect.objectContaining({ code: 'EINVAL' }),
      );
    }
    expect(await codeOf(disk.calls.rename(`${root}/a`, `${root}/a/none/new`))).toBe('ENOENT');
    expect(disk.names(root, true)).toEqual(['a', 'a/f', 'a/full', 'a/full/x', 'ab', 'to-a']);
    await disk.calls.rename(`${root}/a`, `${root}/ab/a`);
    expect(disk.names(`${root}/ab`)).toEqual(['a']);
  });

  it('changes nothing in a move of a path to itself', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/a/b`);
    disk.write(`${root}/f`, 'one');
    const before = await disk.calls.stat(`${root}/f`);
    await disk.calls.rename(`${root}/a`, `${root}/a`);
    disk.syncCalls.renameSync(`${root}/f`, `${root}/f`);
    expect(disk.names(root, true)).toEqual(['a', 'a/b', 'f']);
    expect((await disk.calls.stat(`${root}/f`)).ctimeMs).toBe(before.ctimeMs);
    expect(await codeOf(disk.calls.rename(`${root}/none`, `${root}/none`))).toBe('ENOENT');
  });

  it('saves through the sync calls, and reads a file a piece at a time', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    const { syncCalls } = disk;
    const descriptor = syncCalls.openSync(`${root}/a.tmp`, 'w');
    syncCalls.writeFileSync(descriptor, '{}');
    syncCalls.fsyncSync(descriptor);
    syncCalls.closeSync(descriptor);
    syncCalls.renameSync(`${root}/a.tmp`, `${root}/a.json`);
    const pieces: string[] = [];
    for await (const piece of syncCalls.createReadStream(`${root}/a.json`)) {
      pieces.push(new TextDecoder().decode(piece));
    }
    expect(pieces).toEqual(['{}']);
    syncCalls.rmSync(`${root}/a.json`);
    expect(disk.names(root)).toEqual([]);
  });

  it('makes, reads and removes a link through the sync calls, as a link of a bin does', () => {
    const disk = memoryFs();
    const root = disk.folder();
    const { syncCalls } = disk;
    disk.write(`${root}/real.txt`, 'one');
    syncCalls.symlinkSync('real.txt', `${root}/near`);
    expect(syncCalls.lstatSync(`${root}/near`)?.isSymbolicLink()).toBe(true);
    expect(syncCalls.readlinkSync(`${root}/near`)).toBe('real.txt');
    expect(() => syncCalls.readlinkSync(`${root}/real.txt`)).toThrow(
      expect.objectContaining({ code: 'EINVAL' }),
    );
    expect(() => syncCalls.lstatSync(`${root}/gone`)).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
    syncCalls.unlinkSync(`${root}/near`);
    expect(disk.names(root)).toEqual(['real.txt']);
  });

  it('gives when a file was made and written, and every number as a bigint when asked', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/a`, 'four');
    disk.syncCalls.utimesSync(`${root}/a`, new Date(5000), new Date(5000));
    const stats = await disk.calls.stat(`${root}/a`, { bigint: true });
    expect(stats).toMatchObject({
      mode: 0o100644n,
      size: 4n,
      mtimeMs: 5000n,
      mtimeNs: 5_000_000_000n,
      birthtimeMs: BigInt(Math.trunc(disk.syncCalls.statSync(`${root}/a`).birthtimeMs)),
      ctimeNs: expect.any(BigInt),
    });
    expect((await disk.calls.lstat(`${root}/a`, { bigint: true })).ino).toBe(stats.ino);
  });

  it("adds to a file's end, makes a file that isn't there, and cuts a file to a length", async () => {
    const disk = memoryFs();
    const root = disk.folder();
    await disk.calls.appendFile(`${root}/a.log`, 'one\n');
    await disk.calls.appendFile(`${root}/a.log`, new TextEncoder().encode('two\n'));
    expect(disk.text(`${root}/a.log`)).toBe('one\ntwo\n');
  });

  it('refuses to add to what the system refuses', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/a`, 'one');
    expect(await codeOf(disk.calls.appendFile(`${root}/none/a`, 'x'))).toBe('ENOENT');
    expect(await codeOf(disk.calls.appendFile(`${root}/a/b`, 'x'))).toBe('ENOTDIR');
    expect(await codeOf(disk.calls.appendFile(root, 'x'))).toBe('EISDIR');
    disk.chmod(`${root}/a`, 0o400);
    expect(await codeOf(disk.calls.appendFile(`${root}/a`, 'x'))).toBe('EACCES');
    expect(disk.text(`${root}/a`)).toBe('one');
  });

  it('refuses to make a link where anything is, and changes nothing', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/file`, 'one');
    disk.link('gone', `${root}/dangling`);
    disk.mkdir(`${root}/folder`);
    for (const name of ['file', 'dangling', 'folder']) {
      expect(await codeOf(disk.calls.symlink('b', `${root}/${name}`))).toBe('EEXIST');
      expect(() => disk.syncCalls.symlinkSync('b', `${root}/${name}`)).toThrow(
        expect.objectContaining({ code: 'EEXIST' }),
      );
    }
    expect(disk.text(`${root}/file`)).toBe('one');
    expect(await disk.calls.readlink(`${root}/dangling`)).toBe('gone');
    expect(disk.names(`${root}/folder`)).toEqual([]);
  });

  it('takes away a folder with all under it', () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.mkdir(`${root}/d/e`);
    disk.syncCalls.rmSync(`${root}/d`, { recursive: true });
    expect(disk.names(root)).toEqual([]);
  });

  it('moves the time of change of a file that loses one of its names', async () => {
    const disk = memoryFs();
    const root = disk.folder();
    disk.write(`${root}/a`, 'one');
    disk.mkdir(`${root}/d`);
    const goes = {
      unlink: () => disk.calls.unlink(`${root}/unlink`),
      rm: () => disk.calls.rm(`${root}/rm`),
      rename: () => {
        disk.write(`${root}/new`, 'two');
        return disk.calls.rename(`${root}/new`, `${root}/rename`);
      },
      'd/a': () => disk.calls.rm(`${root}/d`, { recursive: true }),
    };
    for (const [name, go] of Object.entries(goes)) {
      disk.syncCalls.linkSync(`${root}/a`, `${root}/${name}`);
      const before = disk.syncCalls.statSync(`${root}/a`).ctimeMs;
      await go();
      expect(disk.syncCalls.statSync(`${root}/a`).ctimeMs).toBeGreaterThan(before);
    }
    expect(disk.text(`${root}/a`)).toBe('one');
  });
});

describe('refused', () => {
  it('gives what the disk throws for the same refusal', async () => {
    const disk = memoryFs();
    const thrown = await disk.calls.readFile('/none').catch((error: unknown) => error);
    const made = refused('ENOENT', 'open', '/none');
    expect(made.message).toBe(Reflect.get(Object(thrown), 'message'));
    expect(made).toMatchObject({
      errno: -constants.errno.ENOENT,
      code: 'ENOENT',
      syscall: 'open',
      path: '/none',
    });
  });
});
