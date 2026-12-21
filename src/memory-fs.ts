/**
 * A folder tree held in memory, with links, for tests that wait on no real disk. Its `calls` answer
 * the `node:fs/promises` calls of a save, of an app's reads and output files, and of
 * isomorphic-git, which takes them as its `fs`. Its `syncCalls` answer the `node:fs` calls of a
 * JSON file's save and of a read a piece at a time. It refuses as the system does, with its codes:
 * what is not there (ENOENT), a file where a folder should be (ENOTDIR or EEXIST), a folder where a
 * file should be (EISDIR), a folder that is not empty (ENOTEMPTY) and what a mode keeps from the
 * app (EACCES).
 * A link leads where it names, and a call follows it as the system does. A sync is done at once.
 * The app owns every entry, so only the owner's part of a mode counts.
 */
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  bytesOf,
  COPYFILE_EXCL,
  MADE_MODE,
  MAY,
  readAs,
  readInto,
  refused,
  statsOf,
  UMASK,
} from './memory-fs-entry.ts';
import { EntryTree } from './memory-fs-tree.ts';
import type {
  Entry,
  Held,
  ReadOptions,
  ReaddirOptions,
  RmOptions,
  StatOptions,
} from './memory-fs-entry.ts';

export { refused };
export type { ReadOptions, ReaddirOptions, RmOptions, StatOptions };

/** A disk with only its top folder, `/`. */
export class MemoryFs {
  private readonly tree = new EntryTree();
  /** The count of changes, which gives each new entry its inode too. */
  private count = 0n;
  private folders = 0;
  /** The path that each file descriptor of `openSync` holds open. */
  private readonly descriptors = new Map<number, string>();
  private lastDescriptor = 2;

  constructor() {
    this.tree.set(sep, this.made({ kind: 'folder' }));
  }

  /** `held`, as an entry with a new inode and `mode`, written now. */
  private made(held: Held, mode: number = MADE_MODE[held.kind]): Entry {
    this.count += 1n;
    const now = Date.now();
    return { ...held, mode, ino: this.count, bornMs: now, writtenMs: now, changed: this.count };
  }

  /** The bytes of the file at a path, through any link, where its mode lets the app read it. */
  bytes(path: string): Uint8Array {
    const { entry } = this.tree.found(path, 'open');
    if (entry.kind !== 'file') {
      throw refused('EISDIR', 'read', path);
    }
    if ((entry.mode & MAY.read) === 0) {
      throw refused('EACCES', 'open', path);
    }
    return entry.bytes;
  }

  /**
   * Throws unless the folder that holds `at` lets the app change its names. `real` has found that
   * folder already.
   */
  private mayChange(at: string, syscall: string, path: string): void {
    const folder = this.tree.get(dirname(at))!;
    if ((folder.mode & MAY.write) === 0) {
      throw refused('EACCES', syscall, path);
    }
  }

  /** Gives the file at `at` new bytes, written now, as a write over it in place does. */
  private rewrite(at: string, bytes: Uint8Array): void {
    const file = this.tree.get(at)!;
    this.count += 1n;
    this.tree.set(at, {
      ...file,
      kind: 'file',
      bytes,
      writtenMs: Date.now(),
      changed: this.count,
    });
  }

  /**
   * Puts an entry at a path whose folder is there, and says where it really went. A file over a
   * file is a write in place, which keeps its inode and its mode. A new entry takes `mode`.
   */
  private put(path: string, held: Held, syscall: string, mode?: number): string {
    const at = this.tree.real(path, syscall);
    const there = this.tree.get(at);
    if (there?.kind === 'folder') {
      throw refused('EISDIR', syscall, path);
    }
    if (there?.kind === 'file' && held.kind === 'file') {
      if ((there.mode & MAY.write) === 0) {
        throw refused('EACCES', syscall, path);
      }
      this.rewrite(at, held.bytes);
      return at;
    }
    this.mayChange(at, syscall, path);
    this.tree.set(at, this.made(held, mode));
    return at;
  }

  /** Makes one folder in a folder that is there, as `mkdir` without `recursive` does. */
  private makeFolder(path: string): undefined {
    const at = this.tree.real(path, 'mkdir');
    if (this.tree.get(at) !== undefined) {
      throw refused('EEXIST', 'mkdir', path);
    }
    this.put(at, { kind: 'folder' }, 'mkdir');
    return undefined;
  }

  /** Makes a folder and those on the way, as `mkdir` with `recursive` does: the first it made. */
  private makeFolders(path: string): string | undefined {
    if (path === sep) {
      return undefined;
    }
    const first = this.makeFolders(dirname(path));
    const at = this.tree.real(path, 'mkdir');
    const entry = this.tree.get(at);
    if (entry?.kind === 'folder') {
      return first;
    }
    if (entry !== undefined) {
      throw refused('EEXIST', 'mkdir', path);
    }
    this.mayChange(at, 'mkdir', path);
    this.tree.set(at, this.made({ kind: 'folder' }));
    return first ?? path;
  }

  /** Takes away the entry at a path, without following a link at its end. */
  private remove(path: string, syscall: string, folder: boolean): void {
    const { at, entry } = this.tree.found(path, syscall, false);
    if (folder && entry.kind !== 'folder') {
      throw refused('ENOTDIR', syscall, path);
    }
    if (!folder && entry.kind === 'folder') {
      throw refused('EISDIR', syscall, path);
    }
    if (folder && this.tree.namesAt(at).length > 0) {
      throw refused('ENOTEMPTY', syscall, path);
    }
    this.mayChange(at, syscall, path);
    this.tree.delete(at);
  }

  /**
   * Takes a path away, and with `recursive` a folder and all under it, as `rm` does. With `force`,
   * a path that is not there, or that a missing folder on the way leaves out, is no refusal.
   */
  private removePath(path: string, options: RmOptions = {}): void {
    const force = options.force === true;
    let at: string;
    try {
      at = this.tree.real(path, 'unlink', false);
    } catch (error) {
      if (force && Reflect.get(Object(error), 'code') === 'ENOENT') {
        return;
      }
      throw error;
    }
    const entry = this.tree.get(at);
    if (entry === undefined) {
      if (!force) {
        throw refused('ENOENT', 'unlink', path);
      }
      return;
    }
    if (entry.kind === 'folder' && options.recursive !== true) {
      throw refused('EISDIR', 'unlink', path);
    }
    this.mayChange(at, 'unlink', path);
    for (const [each] of this.tree.under(at)) {
      this.tree.delete(each);
    }
  }

  /**
   * Moves what is at a path, and all under it, to another, as `rename` does. A move of a path to
   * itself changes nothing, and a folder can't go into itself.
   */
  private move(from: string, to: string): void {
    const { at, entry } = this.tree.found(from, 'rename', false);
    const target = this.tree.real(to, 'rename', false);
    const there = this.tree.get(target);
    if (there === entry) {
      return;
    }
    if (entry.kind === 'folder' && target.startsWith(join(at, sep))) {
      throw refused('EINVAL', 'rename', to);
    }
    this.mayChange(at, 'rename', from);
    if (there?.kind === 'folder' && entry.kind !== 'folder') {
      throw refused('EISDIR', 'rename', to);
    }
    if (there !== undefined && there.kind !== 'folder' && entry.kind === 'folder') {
      throw refused('ENOTDIR', 'rename', to);
    }
    if (there?.kind === 'folder' && this.tree.namesAt(target).length > 0) {
      throw refused('ENOTEMPTY', 'rename', to);
    }
    this.mayChange(target, 'rename', to);
    const moved = this.tree.under(at);
    for (const [each] of moved) {
      this.tree.delete(each);
    }
    this.count += 1n;
    for (const [each, kept] of moved) {
      const changed = each === at ? { ...kept, changed: this.count } : kept;
      this.tree.set(join(target, relative(at, each)), changed);
    }
  }

  /** Adds bytes to the end of a file, or makes it with them, as `appendFile` does. */
  private append(path: string, held: Uint8Array | string): void {
    const there = this.tree.get(this.tree.real(path, 'open'));
    const before = there?.kind === 'file' ? there.bytes : new Uint8Array();
    this.put(path, { kind: 'file', bytes: Buffer.concat([before, bytesOf(held)]) }, 'open');
  }

  /** Copies a file's bytes to a path, as `copyFile` does. */
  private copy(from: string, to: string, flags: number): void {
    const bytes = new Uint8Array(this.bytes(from));
    if ((flags & COPYFILE_EXCL) !== 0 && this.has(to)) {
      throw refused('EEXIST', 'copyfile', to);
    }
    this.put(to, { kind: 'file', bytes }, 'copyfile');
  }

  /** Opens a file anew to write it, with `'w'`, or a file or folder to read: where it really is. */
  private opened(path: string, flags: string): string {
    if (flags === 'w') {
      return this.put(path, { kind: 'file', bytes: new Uint8Array() }, 'open');
    }
    const { at, entry } = this.tree.found(path, 'open');
    if ((entry.mode & MAY.read) === 0) {
      throw refused('EACCES', 'open', path);
    }
    return at;
  }

  /**
   * A file's bytes a piece at a time, as a stream of `createReadStream` gives them.
   *
   * @yields The file's bytes, in one piece.
   */
  private async *pieces(path: string): AsyncGenerator<Uint8Array> {
    yield new Uint8Array(this.bytes(path));
  }

  /** The calls of `node:fs/promises` that this disk answers, for `vi.mock` or isomorphic-git. */
  readonly calls = {
    /** As `lstat`: what is at `path`, not through a last link. */
    lstat: async (path: string, options?: StatOptions) => this.syncCalls.lstatSync(path, options),
    /** As `stat`: what is at `path`, through any link. */
    stat: async (path: string, options?: StatOptions) =>
      statsOf(this.tree.found(path, 'stat').entry, options),
    /** As `realpath`: where `path` really is, through every link on it. */
    realpath: async (path: string) => this.tree.found(path, 'realpath').at,
    /** As `access`: refuses when nothing is at `path`. */
    access: async (path: string) => void this.tree.found(path, 'access'),
    /** As `readFile`: the file's bytes, or its text in an encoding. */
    readFile: async (path: string, options?: ReadOptions) => readAs(this.bytes(path), options),
    /** As `writeFile`: makes or replaces a file, with `mode` for a new one. */
    writeFile: async (path: string, held: Uint8Array | string, options: { mode?: number } = {}) =>
      void this.put(
        path,
        { kind: 'file', bytes: bytesOf(held) },
        'open',
        options.mode === undefined ? undefined : options.mode & ~UMASK,
      ),
    /** As `appendFile`: adds to the end of a file, or makes it with what it holds. */
    appendFile: async (path: string, held: Uint8Array | string) => this.append(path, held),
    /** As `readdir`: a folder's names, or its entries with `withFileTypes`. */
    readdir: async (path: string, options: ReaddirOptions = {}) => this.tree.readdir(path, options),
    /** As `mkdir`: makes a folder, and with `recursive` the folders above it. */
    mkdir: async (path: string, options: { recursive?: boolean } = {}) =>
      options.recursive === true ? this.makeFolders(resolve(path)) : this.makeFolder(path),
    /** As `copyFile`: copies a file, and with `COPYFILE_EXCL` refuses one there already. */
    copyFile: async (from: string, to: string, flags = 0) => this.copy(from, to, flags),
    /** As `open`: the file at `path`, opened with `flags`. */
    open: async (path: string, flags: string) => {
      const at = this.opened(path, flags);
      return {
        /** Replaces what the open file holds. */
        writeFile: async (held: Uint8Array | string) => this.rewrite(at, bytesOf(held)),
        /** Reads into `buffer` from `position`, and says how many bytes it read: none at the end. */
        read: async (buffer: Uint8Array, offset: number, length: number, position: number) =>
          readInto(this.bytes(at), buffer, offset, length, position),
        /** Done at once, as each write is. */
        sync: async () => {},
        /** Closes the file. */
        close: async () => {},
      };
    },
    /** As `rename`: moves what is at `from` to `to`. */
    rename: async (from: string, to: string) => this.move(from, to),
    /** As `rm`: removes what is at `path`, and a folder whole with `recursive`. */
    rm: async (path: string, options?: RmOptions) => this.removePath(path, options),
    /** As `rmdir`: removes an empty folder. */
    rmdir: async (path: string) => this.remove(path, 'rmdir', true),
    /** As `unlink`: removes a file or a link. */
    unlink: async (path: string) => this.remove(path, 'unlink', false),
    /** As `readlink`: where the link at `path` leads. */
    readlink: async (path: string) => this.syncCalls.readlinkSync(path),
    /** As `symlink`: makes a link at `path` that leads to `to`. */
    symlink: async (to: string, path: string) => this.link(to, path),
    /** As `chmod`: sets the mode of what is at `path`. */
    chmod: async (path: string, mode: number) => this.chmod(path, mode),
  };

  /** The calls of `node:fs` that a JSON file's save, a read a piece at a time and a link make. */
  readonly syncCalls = {
    /** As `openSync`: opens the file at `path` with `flags`, and gives its file descriptor. */
    openSync: (path: string, flags: string) => {
      this.lastDescriptor += 1;
      this.descriptors.set(this.lastDescriptor, this.opened(path, flags));
      return this.lastDescriptor;
    },
    /** As `writeFileSync` on a file descriptor: replaces what its file holds. */
    writeFileSync: (descriptor: number, held: Uint8Array | string) =>
      this.rewrite(this.descriptors.get(descriptor)!, bytesOf(held)),
    /** As `fsyncSync`: done at once, as each write is. */
    fsyncSync: () => {},
    /** As `closeSync`: closes a file descriptor. */
    closeSync: (descriptor: number) => void this.descriptors.delete(descriptor),
    /** As `renameSync`: moves what is at `from` to `to`. */
    renameSync: (from: string, to: string) => this.move(from, to),
    /** As `copyFileSync`: copies a file, and with `COPYFILE_EXCL` refuses one there already. */
    copyFileSync: (from: string, to: string, flags = 0) => this.copy(from, to, flags),
    /** As `rmSync`: removes what is at `path`, and a folder whole with `recursive`. */
    rmSync: (path: string, options?: RmOptions) => this.removePath(path, options),
    /** As `createReadStream`: the file's bytes, a piece at a time. */
    createReadStream: (path: string) => this.pieces(path),
    /** As `lstatSync`: what is at `path`, not through a last link. */
    lstatSync: (path: string, options?: StatOptions) =>
      statsOf(this.tree.found(path, 'lstat', false).entry, options),
    /** As `readlinkSync`: where the link at `path` leads. */
    readlinkSync: (path: string) => this.tree.readlink(path),
    /** As `symlinkSync`: makes a link at `path` that leads to `to`. */
    symlinkSync: (to: string, path: string) => this.link(to, path),
    /** As `unlinkSync`: removes a file or a link. */
    unlinkSync: (path: string) => this.remove(path, 'unlink', false),
  };

  /** A new empty folder, as a test's own. */
  folder(): string {
    this.folders += 1;
    const path = join(sep, `folder-${this.folders}`);
    this.makeFolders(path);
    return path;
  }

  /** Makes a folder and those on the way. */
  mkdir(path: string): void {
    this.makeFolders(resolve(path));
  }

  /** Writes a file in a folder that is there. */
  write(path: string, text: Uint8Array | string): void {
    this.put(path, { kind: 'file', bytes: bytesOf(text) }, 'open');
  }

  /** Makes a link at a path where nothing is, to where it leads. */
  link(to: string, path: string): void {
    const at = this.tree.real(path, 'symlink', false);
    if (this.tree.get(at) !== undefined) {
      throw refused('EEXIST', 'symlink', path);
    }
    this.mayChange(at, 'symlink', path);
    this.tree.set(at, this.made({ kind: 'link', to }));
  }

  /** Sets the mode of what is at a path, through any link, as `chmod` does. */
  chmod(path: string, mode: number): void {
    const { at, entry } = this.tree.found(path, 'chmod');
    this.count += 1n;
    this.tree.set(at, { ...entry, mode, changed: this.count });
  }

  /** Sets when a file was last written, as `utimes` does. */
  touch(path: string, when: Date): void {
    const { at, entry } = this.tree.found(path, 'utime');
    this.count += 1n;
    this.tree.set(at, { ...entry, writtenMs: when.getTime(), changed: this.count });
  }

  /** When what is at a path was made, as `stat` gives it in `birthtimeMs`. */
  bornAt(path: string): number {
    return this.tree.found(path, 'stat').entry.bornMs;
  }

  /** Takes away what is at a path, and a folder with all under it. */
  removeAll(path: string): void {
    this.removePath(path, { recursive: true });
  }

  /** Whether the disk keeps names apart that differ only in case. A Mac's usually does not. */
  keepCaseApart(keeps: boolean): void {
    this.tree.keepsCase = keeps;
  }

  /** What a file holds, as text, through any link. */
  text(path: string): string {
    return new TextDecoder().decode(this.bytes(path));
  }

  /** Whether anything is at a path, through any link: not when a folder on the way is gone. */
  has(path: string): boolean {
    try {
      return this.tree.get(this.tree.real(path, 'access')) !== undefined;
    } catch {
      return false;
    }
  }

  /** The names in a folder, in order, and with `recursive` the paths of all under it. */
  names(path: string, recursive = false): string[] {
    return this.tree.paths(path, recursive).toSorted();
  }

  /** What `readdir` gives for a folder, at once. */
  listing(path: string, options: ReaddirOptions = {}) {
    return this.tree.readdir(path, options);
  }

  /** What `stat` gives for what is at a path, through any link, at once. */
  stats(path: string, options?: StatOptions) {
    return statsOf(this.tree.found(path, 'stat').entry, options);
  }

  /** Where a path really is, through every link on it. */
  realpath(path: string): string {
    return this.tree.found(path, 'realpath').at;
  }
}

/** A disk with only its top folder, `/`. */
export const memoryFs = (): MemoryFs => new MemoryFs();
