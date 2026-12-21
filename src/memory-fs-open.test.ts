import { constants } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { memoryFs } from './memory-fs.ts';

/** Reads what an open file holds, from its start or from where the last read or write ended. */
async function readOf(
  file: {
    read: (...of: [Uint8Array, number, number, number | null]) => Promise<{ bytesRead: number }>;
  },
  position: number | null = 0,
) {
  const buffer = new Uint8Array(16);
  const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
  return new TextDecoder().decode(buffer.subarray(0, bytesRead));
}

/** The code a call refused with. */
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => 'no refusal',
    (error: { code: string }) => error.code,
  );

describe('memoryFs, by the flags of an open file', () => {
  /** What a file that holds `one` holds after the writes `AB` and `C` through each flag. */
  const OVER = { 'r+': 'ABC', w: 'ABC', 'w+': 'ABC', a: 'oneABC', 'a+': 'oneABC' };

  it.each(Object.entries(OVER))(
    'writes over or adds to a file opened with %s',
    async (flag, held) => {
      const disk = memoryFs();
      disk.write('/f', 'one');
      const file = await disk.calls.open('/f', flag);
      await file.writeFile('AB');
      await file.writeFile('C');
      expect(disk.text('/f')).toBe(held);
    },
  );

  it('writes in the place of what is there, and keeps the rest', async () => {
    const disk = memoryFs();
    disk.write('/f', 'three');
    const file = await disk.calls.open('/f', 'r+');
    await file.writeFile('TH');
    expect(disk.text('/f')).toBe('THree');
    expect(await readOf(file, null)).toBe('ree');
    expect(await readOf(file, null)).toBe('');
    expect(await readOf(file)).toBe('THree');
  });

  it.each(['w', 'wx', 'w+', 'wx+', 'a', 'ax', 'a+', 'ax+'])(
    'makes a file that is not there with %s, with the mode asked for',
    async (flag) => {
      const disk = memoryFs();
      const file = await disk.calls.open('/f', flag, 0o666);
      await file.writeFile('one');
      expect(disk.text('/f')).toBe('one');
      expect(disk.syncCalls.statSync('/f').mode).toBe(0o100644);
      disk.syncCalls.openSync('/g', flag, 0o600);
      expect(disk.syncCalls.statSync('/g').mode).toBe(0o100600);
    },
  );

  it('refuses with r and r+ a file that is not there, and with r+ a folder', async () => {
    const disk = memoryFs();
    disk.mkdir('/d');
    expect(await codeOf(disk.calls.open('/f'))).toBe('ENOENT');
    expect(await codeOf(disk.calls.open('/f', 'r+'))).toBe('ENOENT');
    expect(await codeOf(disk.calls.open('/d', 'r+'))).toBe('EISDIR');
  });

  it.each(['wx', 'wx+', 'ax', 'ax+'])('refuses with %s a path that is taken', async (flag) => {
    const disk = memoryFs();
    disk.write('/f', 'one');
    disk.mkdir('/d');
    disk.link('/gone', '/l');
    for (const path of ['/f', '/d', '/l']) {
      expect(await codeOf(disk.calls.open(path, flag))).toBe('EEXIST');
      expect(() => disk.syncCalls.openSync(path, flag)).toThrow(
        expect.objectContaining({ code: 'EEXIST' }),
      );
      expect(await codeOf(disk.calls.writeFile(path, 'two', { flag }))).toBe('EEXIST');
    }
    expect(disk.text('/f')).toBe('one');
    expect(disk.has('/gone')).toBe(false);
  });

  it('refuses a write to a file opened to read, and a read of one opened to write', async () => {
    const disk = memoryFs();
    disk.write('/f', 'one');
    const read = await disk.calls.open('/f', 'r');
    expect(await codeOf(read.writeFile('two'))).toBe('EBADF');
    const folder = await disk.calls.open('/', 'r');
    expect(await codeOf(folder.writeFile('two'))).toBe('EBADF');
    const added = await disk.calls.open('/f', 'a');
    expect(await codeOf(readOf(added))).toBe('EBADF');
    const descriptor = disk.syncCalls.openSync('/f', 'r');
    expect(() => disk.syncCalls.writeFileSync(descriptor, 'two')).toThrow(
      expect.objectContaining({ code: 'EBADF' }),
    );
    expect(disk.text('/f')).toBe('one');
  });

  it('refuses a read and a write of a closed file', async () => {
    const disk = memoryFs();
    const file = await disk.calls.open('/f', 'w+');
    await file.close();
    expect(await codeOf(file.writeFile('one'))).toBe('EBADF');
    expect(await codeOf(readOf(file))).toBe('EBADF');
    const descriptor = disk.syncCalls.openSync('/f', 'w');
    disk.syncCalls.closeSync(descriptor);
    expect(() => disk.syncCalls.writeFileSync(descriptor, 'one')).toThrow(
      expect.objectContaining({ code: 'EBADF' }),
    );
    expect(disk.text('/f')).toBe('');
  });

  it('stays on its file when the file moves, and when it goes', async () => {
    const disk = memoryFs();
    const file = await disk.calls.open('/f', 'w+');
    await file.writeFile('a');
    await disk.calls.rename('/f', '/g');
    await file.writeFile('b');
    expect(disk.text('/g')).toBe('ab');
    await disk.calls.unlink('/g');
    await file.writeFile('c');
    expect(await readOf(file)).toBe('abc');
    expect(disk.names('/')).toEqual([]);
  });

  it('refuses flags that Node does not take', async () => {
    const disk = memoryFs();
    expect(await codeOf(disk.calls.open('/f', 'rw'))).toBe('ERR_INVALID_ARG_VALUE');
  });

  it('follows the flag of writeFile and appendFile', async () => {
    const disk = memoryFs();
    await disk.calls.writeFile('/f', 'one', { flag: 'wx' });
    await disk.calls.writeFile('/f', 'two', { flag: 'a' });
    expect(disk.text('/f')).toBe('onetwo');
    await disk.calls.writeFile('/f', 'ONE', { flag: 'r+' });
    expect(disk.text('/f')).toBe('ONEtwo');
    expect(await codeOf(disk.calls.writeFile('/f', 'x', { flag: 'r' }))).toBe('EBADF');
    expect(await codeOf(disk.calls.appendFile('/f', 'x', { flag: 'ax' }))).toBe('EEXIST');
    await disk.calls.appendFile('/log', 'one', { mode: 0o600 });
    expect(disk.syncCalls.statSync('/log').mode).toBe(0o100600);
  });

  it.each([[], [undefined], [null], [-1]])(
    'reads on from the last read with the position %s',
    async (...position) => {
      const disk = memoryFs();
      disk.write('/f', 'abcde');
      const file = await disk.calls.open('/f');
      const buffer = new Uint8Array(2);
      const pieces: string[] = [];
      for (let read = 0; read < 4; read += 1) {
        const { bytesRead } = await file.read(buffer, 0, 2, ...position);
        pieces.push(new TextDecoder().decode(buffer.subarray(0, bytesRead)));
      }
      expect(pieces).toEqual(['ab', 'cd', 'e', '']);
    },
  );

  it('takes the bits of node:fs in the place of a flag, and null as r', async () => {
    const { O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_TRUNC, O_WRONLY } = constants;
    const disk = memoryFs();
    const made = await disk.calls.open('/f', O_CREAT | O_EXCL | O_WRONLY, 0o600);
    await made.writeFile('one');
    expect(await codeOf(readOf(made))).toBe('EBADF');
    expect(disk.syncCalls.statSync('/f').mode).toBe(0o100600);
    expect(await codeOf(disk.calls.open('/f', O_CREAT | O_EXCL | O_WRONLY))).toBe('EEXIST');
    for (const flags of [O_RDONLY, null]) {
      const read = await disk.calls.open('/f', flags);
      expect(await readOf(read)).toBe('one');
      expect(await codeOf(read.writeFile('x'))).toBe('EBADF');
      expect(await codeOf(disk.calls.open('/none', flags))).toBe('ENOENT');
      expect(Reflect.apply(disk.syncCalls.openSync, undefined, ['/f', flags])).toEqual(
        expect.any(Number),
      );
    }
    await (await disk.calls.open('/f', O_WRONLY | O_APPEND)).writeFile('two');
    const both = await disk.calls.open('/f', O_RDWR | O_EXCL);
    await both.writeFile('ONE');
    expect(await readOf(both)).toBe('ONEtwo');
    await disk.calls.open('/f', O_RDONLY | O_TRUNC);
    expect(disk.text('/f')).toBe('');
    expect(await codeOf(disk.calls.open('/', O_RDONLY | O_TRUNC))).toBe('EISDIR');
    expect(await codeOf(disk.calls.open('/f', O_WRONLY | O_RDWR))).toBe('EINVAL');
  });

  it('refuses with the bits a link that it may not follow, and a file where only a folder may be', async () => {
    const disk = memoryFs();
    disk.write('/f', 'one');
    disk.link('f', '/l');
    expect(await codeOf(disk.calls.open('/l', constants.O_NOFOLLOW))).toBe('ELOOP');
    expect(await readOf(await disk.calls.open('/f', constants.O_NOFOLLOW))).toBe('one');
    expect(await codeOf(disk.calls.open('/f', constants.O_DIRECTORY))).toBe('ENOTDIR');
    expect(await codeOf(disk.calls.open('/', constants.O_DIRECTORY))).toBe('no refusal');
  });

  it('follows the bits and null as the flag of writeFile', async () => {
    const { O_CREAT, O_EXCL, O_WRONLY } = constants;
    const disk = memoryFs();
    const flag = O_CREAT | O_EXCL | O_WRONLY;
    /** Node takes a flag of null, and its types leave that out. */
    const noFlag: { flag?: string } = Object({ flag: null });
    await disk.calls.writeFile('/f', 'one', { flag });
    expect(await codeOf(disk.calls.writeFile('/f', 'two', { flag }))).toBe('EEXIST');
    await disk.calls.appendFile('/f', 'two', noFlag);
    expect(disk.text('/f')).toBe('onetwo');
    await disk.calls.writeFile('/f', 'three', noFlag);
    expect(disk.text('/f')).toBe('three');
  });

  it('refuses to sync a closed file, and to close a descriptor twice', async () => {
    const disk = memoryFs();
    const file = await disk.calls.open('/f', 'w');
    await file.close();
    await file.close();
    expect(await codeOf(file.sync())).toBe('EBADF');
    const descriptor = disk.syncCalls.openSync('/f', 'w');
    disk.syncCalls.closeSync(descriptor);
    for (const call of [disk.syncCalls.fsyncSync, disk.syncCalls.closeSync]) {
      expect(() => call(descriptor)).toThrow(expect.objectContaining({ code: 'EBADF' }));
    }
  });

  it('changes nothing and pads nothing by a write of no bytes, through any flag', async () => {
    const disk = memoryFs();
    const file = await disk.calls.open('/f', 'w');
    await file.writeFile('abc');
    disk.write('/f', '');
    const before = disk.syncCalls.statSync('/f');
    await file.writeFile('');
    await disk.calls.appendFile('/f', '');
    await disk.calls.writeFile('/f', '', { flag: 'r' });
    await (await disk.calls.open('/f', 'r')).writeFile(new Uint8Array());
    await (await disk.calls.open('/', 'r')).writeFile('');
    const after = disk.syncCalls.statSync('/f');
    expect([after.size, after.ctimeMs]).toEqual([0, before.ctimeMs]);
    await file.close();
    expect(await codeOf(file.writeFile(''))).toBe('EBADF');
  });
});
