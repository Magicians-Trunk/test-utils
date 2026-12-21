import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { recordingDisk } from '../test/recording-disk.ts';
import { MemoryDisk } from './memory-disk.ts';

const ROOT = join(sep, 'memory-disk', 'home');
const { memory, host, real, disk, sync, calls } = recordingDisk(ROOT);
const at = (...parts: string[]) => join(ROOT, ...parts);

/** A folder of the wrapped disk, which is no path of the disk in memory. */
const OUTSIDE = join(sep, 'host', 'src');

/** Each form in which node takes a path, for one absolute path. */
const FORMS = {
  'a file URL': (path: string) => pathToFileURL(path),
  'a Buffer': (path: string) => Buffer.from(path),
  'a way up in it': (path: string) => `${sep}host${sep}..${path}`,
  'doubled slashes': (path: string) => path.replaceAll(sep, `${sep}${sep}`),
  'a way from the working folder': (path: string) => relative(process.cwd(), path),
};

beforeEach(() => {
  memory.reset();
  host.syncCalls.rmSync(join(sep, 'host'), { recursive: true, force: true });
  host.mkdir(OUTSIDE);
  calls.length = 0;
});

describe.each(Object.entries(FORMS))('a path that is %s', (_name, form) => {
  it('is in memory as the first path of each kind of call', async () => {
    await disk.writeFile(form(at('f')), 'one');
    expect(await disk.readFile(form(at('f')), 'utf8')).toBe('one');
    sync.appendFileSync(form(at('f')), '!');
    expect(sync.readFileSync(at('f'), 'utf8')).toBe('one!');
    expect(await promisify(sync.stat)(form(at('f')))).toMatchObject({ size: 4 });
    await promisify(sync.unlink)(form(at('f')));
    expect(sync.readdirSync(form(at()))).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('is in memory as the second path of each kind of call', async () => {
    sync.writeFileSync(at('f'), 'one');
    await disk.link(form(at('f')), form(at('linked')));
    await disk.copyFile(form(at('f')), form(at('copied')));
    sync.renameSync(form(at('copied')), form(at('moved')));
    await promisify(sync.symlink)('f', form(at('near')));
    await promisify(sync.copyFile)(at('f'), form(at('again')));
    expect(sync.readdirSync(at())).toEqual(['again', 'f', 'linked', 'moved', 'near']);
    expect(sync.readlinkSync(at('near'))).toBe('f');
    expect(calls).toEqual([]);
  });

  it('is on the real disk when it is elsewhere, and reaches it as it was given', async () => {
    await disk.writeFile(form(join(OUTSIDE, 'f')), 'one');
    sync.appendFileSync(form(join(OUTSIDE, 'f')), '!');
    await promisify(sync.rename)(form(join(OUTSIDE, 'f')), form(join(OUTSIDE, 'g')));
    expect(calls).toEqual(['writeFile', 'appendFileSync', 'rename']);
    expect(host.text(join(OUTSIDE, 'g'))).toBe('one!');
  });

  it('is copied in from the real disk', async () => {
    host.write(join(OUTSIDE, 'f'), 'one');
    await disk.copyFile(form(join(OUTSIDE, 'f')), form(at('a')));
    await Reflect.apply(disk.cp, undefined, [form(join(OUTSIDE, 'f')), form(at('b'))]);
    sync.copyFileSync(form(join(OUTSIDE, 'f')), form(at('c')));
    expect(['a', 'b', 'c'].map((name) => sync.readFileSync(at(name), 'utf8'))).toEqual([
      'one',
      'one',
      'one',
    ]);
  });

  it('makes a temporary folder in memory after the prefix', () => {
    const made: string = Reflect.apply(sync.mkdtempSync, undefined, [form(at('t-'))]);
    expect(sync.readdirSync(at())).toEqual([expect.stringMatching(/^t-.{6}$/u)]);
    expect(sync.statSync(made).isDirectory()).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('the side that gets a call', () => {
  it('leaves to the real module what is no path that it can read', async () => {
    const answers = [
      () => sync.existsSync(''),
      () => Reflect.apply(sync.mkdtempSync, undefined, [undefined]),
      () => sync.readFileSync(new URL('https://example.com/f')),
      () => sync.readFileSync(new URL('file:///memory-disk/home%2Ff')),
    ];
    for (const [index, answer] of answers.entries()) {
      try {
        answer();
      } catch {
        // The real module refuses it.
      }
      expect(calls).toHaveLength(index + 1);
    }
  });

  it('is memory for a look above the folder and beside it, and not one level further', () => {
    host.mkdir(join(sep, '.git'));
    host.mkdir(join(sep, 'memory-disk', '.git', 'x'));
    const beside = [join(sep, '.git'), join(sep, 'memory-disk', '.git'), `${ROOT}-2`];
    expect(beside.map((path) => sync.existsSync(path))).toEqual([false, false, false]);
    expect(sync.existsSync(join(sep, 'memory-disk'))).toBe(true);
    expect(calls).toEqual([]);
    expect(sync.existsSync(join(sep, 'memory-disk', '.git', 'x'))).toBe(true);
    expect(sync.existsSync(join(`${ROOT}-2`, 'x'))).toBe(false);
    expect(calls).toEqual(['existsSync', 'existsSync']);
  });

  it('is memory for the folder at the top of the disk, with all under it', () => {
    const top = recordingDisk(sep);
    top.sync.mkdirSync(join(sep, 'a', 'b'), { recursive: true });
    expect(top.sync.readdirSync(join(sep, 'a'))).toEqual(['b']);
    expect(top.calls).toEqual([]);
  });

  it.each([`${ROOT}${sep}`, `${sep}a${sep}..${ROOT}`])(
    'takes the root %s as its plain path',
    (root) => {
      const made = recordingDisk(root);
      expect(made.memory.root).toBe(ROOT);
      made.sync.mkdirSync(at('a', 'b'), { recursive: true });
      made.sync.rmSync(at('a'), { recursive: true });
      expect(made.sync.readdirSync(at())).toEqual([]);
      expect(made.calls).toEqual([]);
    },
  );

  it('refuses a root that is not absolute', () => {
    expect(() => new MemoryDisk('memory-disk')).toThrow(
      'The folder of a memory disk is an absolute path, and memory-disk is not.',
    );
  });
});

describe('a call from one disk to the other', () => {
  it.each(['rename', 'link', 'copyFile', 'cp'] as const)(
    'refuses %s out of the folder, with both paths, in each form',
    async (name) => {
      sync.writeFileSync(at('f'), 'one');
      const out = join(OUTSIDE, 'f');
      const message = `The memory disk does not answer ${name} from ${at('f')}, in memory, to ${out}, on the real disk.`;
      await expect(disk[name](at('f'), out)).rejects.toThrow(message);
      expect(() => sync[`${name}Sync`](at('f'), out)).toThrow(message.replace(name, `${name}Sync`));
      expect(() => Reflect.apply(sync[name], undefined, [at('f'), out, () => {}])).toThrow(message);
      expect(sync.readdirSync(at())).toEqual(['f']);
      expect(calls).toEqual([]);
    },
  );

  it.each(['rename', 'link'] as const)('refuses %s into the folder too', async (name) => {
    host.write(join(OUTSIDE, 'f'), 'one');
    await expect(disk[name](join(OUTSIDE, 'f'), at('f'))).rejects.toThrow(
      `The memory disk does not answer ${name} from ${join(OUTSIDE, 'f')}, on the real disk, to ${at('f')}, in memory.`,
    );
    expect(sync.existsSync(at('f'))).toBe(false);
    expect(calls).toEqual([]);
  });

  it('goes by where a link is, and not by where it leads', async () => {
    await disk.symlink(at('f'), join(OUTSIDE, 'out'));
    expect(calls).toEqual(['symlink']);
    expect(await host.calls.readlink(join(OUTSIDE, 'out'))).toBe(at('f'));
    sync.symlinkSync(join(OUTSIDE, 'f'), at('in'));
    expect(sync.readlinkSync(at('in'))).toBe(join(OUTSIDE, 'f'));
    expect(calls).toEqual(['symlink']);
  });
});

describe('a name beside the folder', () => {
  const beside = `${ROOT}-2`;
  const refusal = 'The memory disk makes no name beside its folder /memory-disk/home:';

  it('is refused to each call that makes one', async () => {
    sync.writeFileSync(at('f'), 'one');
    const { O_CREAT, O_WRONLY } = real.constants;
    const makes: (() => unknown)[] = [
      () => sync.mkdtempSync(ROOT),
      () => sync.writeFileSync(beside, 'x'),
      () => sync.appendFileSync(beside, 'x'),
      () => sync.mkdirSync(beside),
      () => sync.mkdirSync(join(sep, 'beside'), { recursive: true }),
      () => sync.symlinkSync('f', beside),
      () => sync.renameSync(at('f'), beside),
      () => sync.copyFileSync(at('f'), beside),
      () => sync.cpSync(at(), join(sep, 'memory-disk'), { recursive: true }),
      () => sync.createWriteStream(beside),
      () => sync.openSync(beside, 'w'),
      () => sync.openSync(beside, 'a+'),
      () => sync.openSync(beside, O_CREAT | O_WRONLY),
    ];
    for (const make of makes) {
      expect(make).toThrow(refusal);
    }
    await expect(disk.mkdtemp(ROOT)).rejects.toThrow(`${refusal} ${ROOT}XXXXXX.`);
    await expect(disk.cp(OUTSIDE, beside, { recursive: true })).rejects.toThrow(refusal);
    expect(sync.readdirSync(join(sep, 'memory-disk'))).toEqual(['home']);
    expect(sync.readdirSync(sep)).toEqual(['memory-disk']);
    expect(calls).toEqual([]);
  });

  it('is looked at as before, and the folder itself can go and come back', () => {
    for (const flags of [undefined, 'r', 'r+', 0]) {
      expect(() => sync.openSync(beside, flags!)).toThrow(
        expect.objectContaining({ code: 'ENOENT' }),
      );
    }
    expect(() => sync.statSync(beside)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    sync.rmSync(join(sep, 'memory-disk'), { recursive: true });
    sync.mkdirSync(ROOT, { recursive: true });
    sync.mkdtempSync(`${ROOT}${sep}`);
    expect(sync.readdirSync(ROOT)).toHaveLength(1);
    expect(calls).toEqual([]);
  });
});

/** All that an iterator gives. */
async function all(iterated: AsyncIterable<unknown>): Promise<unknown[]> {
  const found: unknown[] = [];
  for await (const each of iterated) {
    found.push(each);
  }
  return found;
}

describe('glob and watch', () => {
  beforeEach(() => {
    sync.writeFileSync(at('f'), '');
    host.write(join(OUTSIDE, 'g'), '');
  });

  it('give an iterator from the promise calls, on each side', async () => {
    expect(await all(disk.glob(at('*')))).toEqual([at('f')]);
    expect(calls).toEqual([]);
    expect(await all(disk.glob(join(OUTSIDE, '*')))).toEqual([join(OUTSIDE, 'g')]);
    const ends = new AbortController();
    const seen: unknown[] = [];
    const watching = (async () => {
      for await (const change of disk.watch(at(), { signal: ends.signal })) {
        seen.push(change);
        ends.abort();
      }
    })();
    sync.writeFileSync(at('new'), '');
    await expect(watching).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen).toEqual([{ eventType: 'rename', filename: 'new' }]);
    expect(calls).toEqual(['glob']);
  });

  it.each(Object.entries({ 'its path': (path: string) => path, ...FORMS }))(
    'go by the cwd of a relative pattern, as %s',
    async (_name, form) => {
      // Node takes a URL as cwd, and a Buffer only here.
      const inside: { cwd: string } = Object({ cwd: form(at()) });
      expect(sync.globSync('*', inside)).toEqual(['f']);
      expect(await all(disk.glob(['*', 'none'], inside))).toEqual(['f']);
      const found = vi.fn<(error: unknown, names: string[]) => void>();
      const called = new Promise<void>((done) => {
        found.mockImplementation(() => done());
      });
      sync.glob('*', inside, found);
      await called;
      expect(found).toHaveBeenCalledExactlyOnceWith(null, ['f']);
      expect(calls).toEqual([]);
    },
  );

  it('search the real disk for a relative pattern with a cwd there, or with none', () => {
    expect(sync.globSync('*', { cwd: OUTSIDE })).toEqual(['g']);
    expect(sync.globSync('none')).toEqual([]);
    expect(sync.globSync(at('*'), { cwd: OUTSIDE })).toEqual([at('f')]);
    expect(calls).toEqual(['globSync', 'globSync']);
  });

  it('refuse patterns of both disks in one call', () => {
    expect(() => sync.globSync([at('*'), join(OUTSIDE, '*')])).toThrow(
      'The memory disk does not answer globSync on both disks in one call.',
    );
    expect(calls).toEqual([]);
  });
});

/** The promise form that a call of the wrapped module gives promisify. */
async function promised() {
  return 'promised';
}
// promisify hangs a promise form on itself, once it has read it.
Object.assign(promised, { [promisify.custom]: promised });
/** A call of the wrapped module, with two things that hang on it. */
function given() {
  return 'called';
}
Object.assign(given, { [promisify.custom]: promised, note: 'kept' });

describe('what is on the module beside its calls', () => {
  it('keeps the classes of the real module', () => {
    for (const name of ['Stats', 'Dirent', 'ReadStream', 'WriteStream'] as const) {
      expect(sync[name]).toBe(real[name]);
    }
    host.write(join(OUTSIDE, 'f'), 'one');
    expect(sync.createReadStream(join(OUTSIDE, 'f'))).toBeInstanceOf(sync.ReadStream);
  });

  it('sends realpathSync.native and realpath.native where their path belongs', async () => {
    sync.writeFileSync(at('f'), '');
    sync.symlinkSync('f', at('near'));
    host.write(join(OUTSIDE, 'f'), '');
    expect(sync.realpathSync.native(at('near'))).toBe(at('f'));
    expect(await promisify(sync.realpath.native)(at('near'))).toBe(at('f'));
    expect(calls).toEqual([]);
    expect(sync.realpathSync.native(join(OUTSIDE, 'f'))).toBe(join(OUTSIDE, 'f'));
    expect(calls).toEqual(['realpathSync.native']);
  });

  it('keeps what promisify reads on a call, on each side', async () => {
    sync.writeFileSync(at('f'), '');
    const wrapped = memory.sync({ ...real, exists: Object(given) });
    expect(await promisify(wrapped.exists)(OUTSIDE)).toBe('promised');
    expect(await promisify(wrapped.exists)(at('f'))).toBe(true);
    expect(await promisify(wrapped.exists)(at('none'))).toBe(false);
    expect(Reflect.get(wrapped.exists, 'note')).toBe('kept');
    const is = await new Promise((done) => {
      wrapped.exists(at('f'), done);
    });
    expect(is).toBe(true);
  });
});
