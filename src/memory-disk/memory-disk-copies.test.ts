import { join, sep } from 'node:path';
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { recordingDisk } from '../../test/recording-disk.ts';

const {
  memory,
  host,
  disk: wrapped,
  sync,
  calls,
} = recordingDisk(join(sep, 'memory-disk', 'home'));
const at = (...parts: string[]) => join(memory.root, ...parts);
/** A folder of the wrapped disk, new for each test, which is no path of the disk in memory. */
let from = '';

const modeOf = (path: string) => sync.statSync(path).mode & 0o7777;

beforeEach(() => {
  memory.reset();
  from = join(host.folder(), 'src');
  host.mkdir(from);
  calls.length = 0;
});

describe('a copy from the real disk into MemoryDisk', () => {
  it('keeps the mode of a file, over one that is there too', async () => {
    host.write(`${from}/run`, '#!');
    host.chmod(`${from}/run`, 0o755);
    sync.writeFileSync(at('there'), '', { mode: 0o600 });
    await wrapped.copyFile(`${from}/run`, at('there'));
    await wrapped.cp(`${from}/run`, at('new', 'copied'));
    sync.copyFileSync(`${from}/run`, at('at-once'));
    const made = ['there', 'new/copied', 'at-once'].map((name) => at(name));
    expect(made.map(modeOf)).toEqual([0o755, 0o755, 0o755]);
    expect(made.map((path) => sync.readFileSync(path, 'utf8'))).toEqual(['#!', '#!', '#!']);
  });

  it('keeps the mode of each new folder, and of one that is there', async () => {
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
    await expect(wrapped.cp(from, at('d'))).rejects.toMatchObject({
      code: 'ERR_FS_EISDIR',
      message: `Path is a directory: cp returned EISDIR (${from} is a directory (not copied)) ${from}`,
    });
    expect(sync.existsSync(at('d'))).toBe(false);
  });

  describe('with the options of cp', () => {
    /** A tree on the wrapped disk, and in memory a file, a folder and a link to copy onto. */
    beforeEach(() => {
      host.mkdir(`${from}/s`);
      host.write(`${from}/a`, 'new');
      host.write(`${from}/s/b`, 'new');
      host.link(`${from}/a`, `${from}/l`);
      sync.writeFileSync(at('file'), 'old');
      sync.mkdirSync(at('folder'));
      sync.symlinkSync(at('file'), at('link'));
    });

    it('asks the filter of each path with where it goes, and copies nothing it leaves out', async () => {
      const asked: string[] = [];
      const filter = async (source: string, target: string) => {
        asked.push(`${source} ${target}`);
        return !source.endsWith('/s');
      };
      await wrapped.cp(from, at('new', 'copy'), { recursive: true, filter });
      const pairs = ['', '/a', '/l', '/s'].map(
        (each) => `${from}${each} ${at('new', 'copy')}${each}`,
      );
      expect(asked).toEqual(pairs);
      expect(sync.readdirSync(at('new', 'copy'))).toEqual(['a', 'l']);
      await wrapped.cp(from, at('none', 'copy'), { filter: () => false });
      expect(sync.existsSync(at('none'))).toBe(false);
    });

    it('takes the place of a file or a link, unless force is false', async () => {
      await wrapped.cp(`${from}/a`, at('file'), { force: false });
      expect(sync.readFileSync(at('file'), 'utf8')).toBe('old');
      await wrapped.cp(`${from}/a`, at('link'), { errorOnExist: true });
      expect(sync.lstatSync(at('link')).isFile()).toBe(true);
      expect(sync.readFileSync(at('link'), 'utf8')).toBe('new');
      expect(sync.readFileSync(at('file'), 'utf8')).toBe('old');
      sync.writeFileSync(at('folder', 'a'), 'old');
      await wrapped.cp(from, at('folder'), { recursive: true, force: false });
      expect(sync.readFileSync(at('folder', 'a'), 'utf8')).toBe('old');
      expect(sync.readFileSync(at('folder', 's', 'b'), 'utf8')).toBe('new');
    });

    it('refuses what is there with errorOnExist and no force, and the wrong kind always', async () => {
      const strict = { recursive: true, force: false, errorOnExist: true };
      for (const [source, target, code] of [
        ['/a', 'file', 'ERR_FS_CP_EEXIST'],
        ['', 'folder', 'ERR_FS_CP_EEXIST'],
        ['/a', 'folder', 'ERR_FS_CP_NON_DIR_TO_DIR'],
        ['', 'file', 'ERR_FS_CP_DIR_TO_NON_DIR'],
      ] as const) {
        await expect(wrapped.cp(`${from}${source}`, at(target), strict)).rejects.toMatchObject({
          code,
        });
      }
      expect(sync.readFileSync(at('file'), 'utf8')).toBe('old');
      expect(sync.readdirSync(at('folder'))).toEqual([]);
    });

    it('fails an option that it does not follow by its name, and copies nothing', async () => {
      for (const option of ['dereference', 'mode', 'preserveTimestamps', 'verbatimSymlinks']) {
        await expect(wrapped.cp(`${from}/a`, at('new'), { [option]: 1 })).rejects.toThrow(
          `The memory disk does not follow the option ${option} of cp from the real disk.`,
        );
      }
      expect(sync.existsSync(at('new'))).toBe(false);
      await wrapped.cp(`${from}/a`, at('new'), { dereference: undefined });
      expect(sync.readFileSync(at('new'), 'utf8')).toBe('new');
    });
  });
});
