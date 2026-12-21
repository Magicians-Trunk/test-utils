/**
 * A disk in memory under one made-up folder, which a test file puts in the place of `node:fs` and
 * `node:fs/promises`. A call whose path, or for a call of two paths whose second, is under the
 * folder, or is a folder above it or a name in one, works on a `MemoryFs`. There a folder above
 * holds only the way down, unless a test put more in it. Any other call reaches the module it
 * wraps, the real disk in a test. So a test of code that runs on the real disk waits on no disk,
 * reads nothing of the host's folders above it, and still reads the files it ships with.
 *
 *   const disk = new MemoryDisk(join(sep, 'memory-disk'));
 *   vi.mock('node:fs/promises', async (original) => disk.promises(await original()));
 *
 * It answers what `MemoryFs` answers, and the calls of a tool that installs files on top:
 * an append, a hard link, a temporary folder, a copy and a file's copy (from the real disk too), a
 * new file written through a handle as a stream, and a file read whole as a Blob. It also answers a
 * look at a folder or a path at once, `readdirSync`, `statSync` and `realpathSync`, and a file read
 * through a callback, for a tool that finds its config by walking up the folders, or reads through
 * graceful-fs. A call it does not answer fails.
 */
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { Writable } from 'node:stream';
import { bytesOf, COPYFILE_EXCL, readAs, refused, UMASK } from './memory-fs-entry.ts';
import type { ReaddirOptions, ReadOptions, RmOptions, StatOptions } from './memory-fs-entry.ts';
import { MemoryFs } from './memory-fs.ts';

type Call = (...args: never[]) => unknown;
type Promises = typeof import('node:fs/promises');
/** The callback of `readFile` in `node:fs`. */
type ReadDone = (error: unknown, held?: Buffer | string) => void;
/** What `statSync` takes: `stat`'s options, and whether a path that is not there throws. */
type StatSyncOptions = StatOptions & { throwIfNoEntry?: boolean };

/** What `cp` reads of the disk it copies from. */
interface CopySource {
  lstat(path: string): Promise<{ isSymbolicLink(): boolean; isDirectory(): boolean }>;
  readlink(path: string): Promise<string>;
  readFile(path: string): Promise<Uint8Array>;
  readdir(path: string): Promise<string[]>;
}

/** What `copyFileSync` reads of the real disk, for a file it copies in. */
export interface SyncReader {
  /** The bytes of the file at `path`, read at once. */
  readFileSync(path: string | URL): Uint8Array;
}

/** The options of `cp` that the disk answers. */
interface CopyOptions {
  recursive?: boolean;
}

/** The flags of `open` that make a new file to write, which must not be there yet. */
const NEW_FILE = 'wx';

/** The digits of the count in the name of each temporary folder. */
const TEMP_DIGITS = 6;

/** The calls whose second argument is a path too, which the disk answers when it holds that path. */
const TWO_PATHS = new Set(['rename', 'symlink', 'link', 'copyFile', 'cp']);

/** A disk in memory under `root`, made empty with `reset`. */
export class MemoryDisk {
  private disk = new MemoryFs();
  private temps = 0;
  /** The descriptors of the files the disk opened, which a call on one reaches. */
  private readonly descriptors = new Set<number>();

  /** The made-up folder the disk holds. */
  readonly root: string;

  constructor(root: string) {
    this.root = root;
    this.reset();
  }

  /** Empties the disk: only its own folder and the folders above it are there. */
  reset(): void {
    this.disk = new MemoryFs();
    this.temps = 0;
    this.descriptors.clear();
    this.disk.mkdir(this.root);
  }

  /**
   * Whether a call on a path is the disk's: the path is its folder or under it, or a folder above
   * it, or a name in a folder above it, such as the `.git` that a walk up looks for. So a walk up
   * from the disk reads nothing of the real disk. A descriptor is the disk's when it opened it.
   */
  private holds(path: unknown): boolean {
    if (typeof path === 'number') {
      return this.descriptors.has(path);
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
    return (
      this.holds(args[0]) || (TWO_PATHS.has(name.replace(/Sync$/u, '')) && this.holds(args[1]))
    );
  }

  /** Whether anything is at a path, without following a link at its end. */
  private taken(path: string): boolean {
    return (
      this.disk.has(dirname(path)) &&
      this.disk.names(dirname(path)).includes(relative(dirname(path), path))
    );
  }

  /** Adds to the end of a file, which it makes when it is not there. */
  private append(path: string, held: Uint8Array | string, mode?: number): void {
    const old = this.disk.has(path) ? this.disk.bytes(path) : new Uint8Array();
    const added = bytesOf(held);
    const bytes = new Uint8Array(old.length + added.length);
    bytes.set(old);
    bytes.set(added, old.length);
    this.write(path, bytes, mode);
  }

  /** Writes a file, which a new one makes with `mode` less the system's mask, as `writeFile` does. */
  private write(path: string, held: Uint8Array | string, mode?: number): void {
    const made = !this.taken(path);
    this.disk.write(path, bytesOf(held));
    if (made && mode !== undefined) {
      this.disk.chmod(path, mode & ~UMASK);
    }
  }

  /** Makes a folder, and with `recursive` those on the way, as `mkdir` does. */
  private mkdir(path: string, recursive: boolean): void {
    if (recursive) {
      this.disk.mkdir(path);
      return;
    }
    if (this.taken(path)) {
      throw refused('EEXIST', 'mkdir', path);
    }
    if (!this.disk.has(dirname(path))) {
      throw refused('ENOENT', 'mkdir', path);
    }
    this.disk.mkdir(path);
  }

  /** A second name for a file, as `link` makes one. The two names hold the same bytes. */
  private link(existing: string, made: string): void {
    const bytes = this.disk.bytes(existing);
    if (this.taken(made)) {
      throw refused('EEXIST', 'link', made);
    }
    if (!this.disk.has(dirname(made))) {
      throw refused('ENOENT', 'link', made);
    }
    this.disk.write(made, bytes);
  }

  /** A new folder named `prefix` and a count, as `mkdtemp` makes. */
  private mkdtemp(prefix: string): string {
    this.temps += 1;
    const path = `${prefix}${String(this.temps).padStart(TEMP_DIGITS, '0')}`;
    this.mkdir(path, false);
    return path;
  }

  /**
   * Opens a new file at `path` to write, with `mode`, as `open(path, 'wx', mode)` does: anything at
   * `path`, a link too, is there already. Its handle's write stream adds each chunk to the file as
   * it comes. A chunk for a file that went meanwhile goes nowhere, as a write to a removed file
   * does. Any other flags open as `MemoryFs` opens.
   */
  private async open(path: string, flags: string, mode?: number) {
    if (flags !== NEW_FILE) {
      return this.disk.calls.open(path, flags);
    }
    if (this.taken(path)) {
      throw refused('EEXIST', 'open', path);
    }
    await this.disk.calls.writeFile(path, '', { mode });
    const append = (chunk: Uint8Array) => {
      if (this.disk.has(path)) {
        this.append(path, chunk);
      }
    };
    return {
      createWriteStream: () =>
        new Writable({
          write(chunk: Uint8Array, _encoding, written) {
            append(chunk);
            written();
          },
        }),
    };
  }

  /** What a copy reads of the disk that `from` is on: this one, or the real disk. */
  private source(from: string, real: CopySource): CopySource {
    if (!this.holds(from)) {
      return real;
    }
    return {
      lstat: async (path) => this.disk.calls.lstat(path),
      readlink: async (path) => this.disk.calls.readlink(path),
      readFile: async (path) => this.disk.bytes(path),
      readdir: async (path) => this.disk.names(path),
    };
  }

  /** Copies `from`, on either disk, to `to` on this one, with `recursive` a folder and all in it. */
  private async cp(real: CopySource, from: string, to: string, options: CopyOptions = {}) {
    const source = this.source(from, real);
    const stats = await source.lstat(from);
    if (stats.isSymbolicLink()) {
      const leads = await source.readlink(from);
      // A copy of a link takes the place of a link, and of nothing else.
      if (this.lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) {
        this.disk.syncCalls.unlinkSync(to);
      }
      this.disk.link(leads, to);
      return;
    }
    if (!stats.isDirectory()) {
      this.write(to, await source.readFile(from));
      return;
    }
    if (options.recursive !== true) {
      throw refused('EISDIR', 'cp', from);
    }
    this.disk.mkdir(to);
    for (const name of await source.readdir(from)) {
      await this.cp(real, join(from, name), join(to, name), options);
    }
  }

  /** Copies the file `from`, on either disk, to `to` on this one, as `copyFile` does. */
  private async copyFile(real: Promises, from: string | URL, to: string, flags = 0) {
    if (typeof from === 'string' && this.holds(from)) {
      await this.disk.calls.copyFile(from, to, flags);
      return;
    }
    if ((flags & COPYFILE_EXCL) !== 0 && this.taken(to)) {
      throw refused('EEXIST', 'copyfile', to);
    }
    this.write(to, await real.readFile(from));
  }

  /** Copies the file `from`, on either disk, to `to` on this one, as `copyFileSync` does. */
  private copyFileSync(real: SyncReader, from: string | URL, to: string, flags = 0): void {
    if (typeof from === 'string' && this.holds(from)) {
      this.disk.syncCalls.copyFileSync(from, to, flags);
      return;
    }
    if ((flags & COPYFILE_EXCL) !== 0 && this.taken(to)) {
      throw refused('EEXIST', 'copyfile', to);
    }
    this.write(to, real.readFileSync(from));
  }

  /** The calls of `node:fs/promises` that the disk answers. */
  private promised(real: Promises): Record<string, Call> {
    return {
      ...this.disk.calls,
      appendFile: async (path: string, held: Uint8Array | string, options?: { mode?: number }) =>
        this.append(path, held, options?.mode),
      link: async (existing: string, made: string) => this.link(existing, made),
      mkdtemp: async (prefix: string) => this.mkdtemp(prefix),
      open: async (path: string, flags: string, mode?: number) => this.open(path, flags, mode),
      cp: async (from: string, to: string, options?: CopyOptions) =>
        this.cp(real, from, to, options),
      copyFile: async (from: string | URL, to: string, flags?: number) =>
        this.copyFile(real, from, to, flags),
    };
  }

  /**
   * Reads a file for `readFile`'s callback, once the call has returned, as the system does. The
   * callback comes last, after the options or in their place.
   */
  private readFile(path: string, options: ReadOptions | ReadDone, done?: ReadDone): void {
    if (typeof options === 'function') {
      this.readFile(path, null, options);
      return;
    }
    queueMicrotask(() => this.answerRead(path, options, done!));
  }

  /** What `statSync` gives, or nothing for a path that is not there with `throwIfNoEntry` off. */
  private statSync(path: string, options: StatSyncOptions = {}) {
    if (options.throwIfNoEntry === false && !this.disk.has(path)) {
      return undefined;
    }
    return this.disk.stats(path, options);
  }

  /** What `lstatSync` gives: a link itself, or nothing for no entry with `throwIfNoEntry` off. */
  private lstatSync(path: string, options: StatSyncOptions = {}) {
    if (options.throwIfNoEntry === false && !this.taken(path)) {
      return undefined;
    }
    return this.disk.syncCalls.lstatSync(path, options);
  }

  /** Removes an empty folder, as `rmdirSync` does. */
  private rmdirSync(path: string): void {
    if (this.disk.names(path).length > 0) {
      throw refused('ENOTEMPTY', 'rmdir', path);
    }
    this.disk.removeAll(path);
  }

  /** Opens a file, and keeps its descriptor so that a call on it reaches the disk. */
  private openSync(path: string, flags: string): number {
    const descriptor = this.disk.syncCalls.openSync(path, flags);
    this.descriptors.add(descriptor);
    return descriptor;
  }

  /** Writes a file whole, at a path or through a descriptor the disk opened. */
  private writeFileSync(at: string | number, held: Uint8Array | string, options?: object) {
    if (typeof at === 'number') {
      this.disk.syncCalls.writeFileSync(at, held);
      return;
    }
    const mode: unknown = Reflect.get(Object(options), 'mode');
    this.write(at, held, typeof mode === 'number' ? mode : undefined);
  }

  /** Gives `done` what a file holds, or why it can't be read. */
  private answerRead(path: string, options: ReadOptions, done: ReadDone): void {
    let held: ReturnType<typeof readAs>;
    try {
      held = readAs(this.disk.bytes(path), options);
    } catch (error) {
      done(error);
      return;
    }
    done(null, held);
  }

  /** The calls of `node:fs` that the disk answers. */
  private synchronous(real: SyncReader): Record<string, Call> {
    return {
      existsSync: (path: string) => this.disk.has(path),
      readdirSync: (path: string, options?: ReaddirOptions) => this.disk.listing(path, options),
      readFile: (path: string, options: ReadOptions | ReadDone, done?: ReadDone) =>
        this.readFile(path, options, done),
      statSync: (path: string, options?: StatSyncOptions) => this.statSync(path, options),
      realpathSync: (path: string) => this.disk.realpath(path),
      readFileSync: (path: string, options?: ReadOptions) => readAs(this.disk.bytes(path), options),
      writeFileSync: (at: string | number, held: Uint8Array | string, options?: object) =>
        this.writeFileSync(at, held, options),
      openSync: (path: string, flags: string) => this.openSync(path, flags),
      fsyncSync: () => {},
      closeSync: (descriptor: number) => {
        this.disk.syncCalls.closeSync(descriptor);
        this.descriptors.delete(descriptor);
      },
      renameSync: (from: string, to: string) => this.disk.syncCalls.renameSync(from, to),
      copyFileSync: (from: string | URL, to: string, flags?: number) =>
        this.copyFileSync(real, from, to, flags),
      rmdirSync: (path: string) => this.rmdirSync(path),
      mkdtempSync: (prefix: string) => this.mkdtemp(prefix),
      lstatSync: (path: string, options?: StatSyncOptions) => this.lstatSync(path, options),
      readlinkSync: (path: string) => this.disk.syncCalls.readlinkSync(path),
      symlinkSync: (to: string, path: string) => this.disk.syncCalls.symlinkSync(to, path),
      unlinkSync: (path: string) => this.disk.syncCalls.unlinkSync(path),
      appendFileSync: (path: string, held: Uint8Array | string, options?: { mode?: number }) =>
        this.append(path, held, options?.mode),
      mkdirSync: (path: string, options: { recursive?: boolean } = {}) =>
        this.mkdir(path, options.recursive === true),
      rmSync: (path: string, options?: RmOptions) => this.disk.syncCalls.rmSync(path, options),
      openAsBlob: (path: string) =>
        Promise.resolve(new Blob([new Uint8Array(this.disk.bytes(path))])),
    };
  }

  /** `real` with each call for the disk answered from `answers`, through `wrap`. */
  private routed<Module extends object>(
    real: Module,
    answers: () => Record<string, Call>,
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
          const answer = answers()[name];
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
    return this.routed(
      real,
      () => this.promised(real),
      async (answer) => answer(),
    );
  }

  /** `node:fs`, with the disk's calls answered from memory, its `promises` too. */
  sync<Module extends { promises: Promises } & SyncReader>(real: Module): Module {
    // `node:fs` hands out `node:fs/promises` as its `promises`, and so does the disk.
    return this.routed(
      { ...real, promises: this.promises(real.promises) },
      () => this.synchronous(real),
      (answer) => answer(),
    );
  }
}
