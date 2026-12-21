/**
 * A disk in memory under one made-up folder, which a test file puts in the place of `node:fs` and
 * `node:fs/promises`. A call whose path, or for a call of two paths whose second, is under the
 * folder, or is a folder above it or a name in one, works on `memoryNodeFs` of
 * `@magicians/filesystem`, which answers as node does. There a folder above holds only the way
 * down, unless a test put more in it. Any other call reaches the module it wraps, the real disk in
 * a test. So a test of code that runs on the real disk waits on no disk, reads nothing of the
 * host's folders above it, and still reads the files it ships with.
 *
 *   const disk = new MemoryDisk(join(sep, 'memory-disk'));
 *   vi.mock('node:fs/promises', async (original) => disk.promises(await original()));
 *
 * `cp`, `copyFile` and `copyFileSync` also copy from the real disk into memory. A call that memory
 * does not answer fails.
 */
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { memoryNodeFs } from '@magicians/filesystem/memory-node-fs';

type Call = (...args: never[]) => unknown;
type Promises = typeof import('node:fs/promises');

/** What `copyFileSync` reads of the real disk, for a file it copies in. */
export interface SyncReader {
  /** The bytes of the file at `path`, read at once. */
  readFileSync(path: string | URL): Uint8Array;
  /** The mode of the file at `path`, read at once. */
  statSync(path: string | URL): { mode: number } | undefined;
}

/** The options of `cp` that a copy from the real disk follows. */
interface CopyOptions {
  recursive?: boolean;
}

/** The calls that copy, whose first path can be on the real disk. */
const COPIES = new Set(['copyFile', 'cp']);

/** The calls whose second argument is a path too, which the disk answers when it holds that path. */
const TWO_PATHS = new Set(['rename', 'symlink', 'link', ...COPIES]);

/** A number past every file descriptor of the host. Memory counts its own down from 2 ** 31. */
const LAST_REAL_DESCRIPTOR = 2 ** 30;

/** The part of a mode that `chmod` sets, without the bits of the kind of entry. */
const PERMISSIONS = 0o7777;

/** The name of a call's promise form. */
const plain = (name: string) => name.replace(/Sync$/u, '');

/** What `cp` throws for a folder without `recursive`, as node gives it. */
const folderNotCopied = (path: string) =>
  Object.assign(
    new Error(
      `Path is a directory: cp returned EISDIR (${path} is a directory (not copied)) ${path}`,
    ),
    {
      code: 'ERR_FS_EISDIR',
    },
  );

/** A disk in memory under `root`, made empty with `reset`. */
export class MemoryDisk {
  private disk = memoryNodeFs();

  /** The made-up folder the disk holds. */
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    this.reset();
  }

  /** Empties the disk: only its own folder and the folders above it are there. */
  reset(): void {
    this.disk = memoryNodeFs();
    this.disk.fs.mkdirSync(this.root, { recursive: true });
  }

  /**
   * Whether a call on a path is the disk's: the path is its folder or under it, or a folder above
   * it, or a name in a folder above it, such as the `.git` that a walk up looks for. So a walk up
   * from the disk reads nothing of the real disk. A descriptor is the disk's when it opened it.
   */
  private holds(path: unknown): boolean {
    if (typeof path === 'number') {
      return path > LAST_REAL_DESCRIPTOR;
    }
    if (typeof path !== 'string' || !isAbsolute(path)) {
      return false;
    }
    return (
      path === this.root ||
      path.startsWith(`${this.root}${sep}`) ||
      this.above(path) ||
      this.above(dirname(path))
    );
  }

  /** Whether a path is a folder above the disk's own. */
  private above(path: string): boolean {
    return this.root.startsWith(path.endsWith(sep) ? path : `${path}${sep}`);
  }

  /** Whether a call is the disk's: its path, or for a call of two paths its second, is held. */
  private answers(name: string, args: unknown[]): boolean {
    return this.holds(args[0]) || (TWO_PATHS.has(plain(name)) && this.holds(args[1]));
  }

  /** Puts a file from the real disk at `to`, with its mode, as `copyFile` does with `flags`. */
  private put(to: string, held: Uint8Array, mode: number, flags = 0): void {
    const { fs } = this.disk;
    const exclusive = (flags & fs.constants.COPYFILE_EXCL) !== 0;
    fs.writeFileSync(to, held, { flag: exclusive ? 'wx' : 'w' });
    fs.chmodSync(to, mode & PERMISSIONS);
  }

  /** Copies the link `from` on the real disk to `to`, in the place of a link and of nothing else. */
  private async copyLink(real: Promises, from: string, to: string): Promise<void> {
    const { fs } = this.disk;
    const leads = resolve(dirname(from), await real.readlink(from));
    if (fs.lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) {
      fs.unlinkSync(to);
    }
    fs.symlinkSync(leads, to);
  }

  /** Copies `from` on the real disk to `to`, with `recursive` a folder and all in it, as `cp` does. */
  private async copyIn(real: Promises, from: string, to: string, options: CopyOptions = {}) {
    const { fs } = this.disk;
    const stats = await real.lstat(from);
    fs.mkdirSync(dirname(to), { recursive: true });
    if (stats.isDirectory() && options.recursive !== true) {
      throw folderNotCopied(from);
    }
    if (stats.isSymbolicLink()) {
      await this.copyLink(real, from, to);
      return;
    }
    if (!stats.isDirectory()) {
      this.put(to, await real.readFile(from), stats.mode);
      return;
    }
    const made = fs.mkdirSync(to, { recursive: true });
    for (const name of await real.readdir(from)) {
      await this.copyIn(real, join(from, name), join(to, name), options);
    }
    // A folder that was there keeps its mode. A new one gets it last, as it can shut out a write.
    if (made !== undefined) {
      fs.chmodSync(to, stats.mode & PERMISSIONS);
    }
  }

  /**
   * `real` with each call for the disk answered from `answers`, through `wrap`. A copy from the
   * real disk is answered from `copies`.
   */
  private routed<Module extends object>(
    real: Module,
    answers: () => object,
    copies: Record<string, Call>,
    wrap: (answer: () => unknown) => unknown,
  ): Module {
    // The answers are read at each call, so a call after `reset` reaches the new disk.
    const module: Record<string, unknown> = {};
    for (const [name, call] of Object.entries(real)) {
      if (typeof call !== 'function') {
        continue;
      }
      module[name] = (...args: unknown[]) => {
        if (!this.answers(name, args)) {
          return Reflect.apply(call, real, args);
        }
        return wrap(() => {
          const copiesIn = COPIES.has(plain(name)) && !this.holds(args[0]);
          const answer = Reflect.get(copiesIn ? copies : answers(), name);
          if (answer === undefined) {
            throw new Error(`The memory disk does not answer ${name}.`);
          }
          return Reflect.apply(answer, undefined, args);
        });
      };
    }
    return { ...real, ...module, default: { ...real, ...module } };
  }

  /** `node:fs/promises`, with the disk's calls answered from memory. */
  promises(real: Promises): Promises {
    const copies = {
      cp: async (from: string, to: string, options?: CopyOptions) =>
        this.copyIn(real, from, to, options),
      copyFile: async (from: string | URL, to: string, flags?: number) =>
        this.put(to, await real.readFile(from), (await real.stat(from)).mode, flags),
    };
    return this.routed(
      real,
      () => this.disk.promises,
      copies,
      async (answer) => answer(),
    );
  }

  /** `node:fs`, with the disk's calls answered from memory, its `promises` too. */
  sync<Module extends { promises: Promises } & SyncReader>(real: Module): Module {
    const copies = {
      copyFileSync: (from: string | URL, to: string, flags?: number) =>
        this.put(to, real.readFileSync(from), real.statSync(from)!.mode, flags),
    };
    // `node:fs` hands out `node:fs/promises` as its `promises`, and so does the disk.
    return this.routed(
      { ...real, promises: this.promises(real.promises) },
      () => this.disk.fs,
      copies,
      (answer) => answer(),
    );
  }
}
