/**
 * The entries of the folder tree that `memory-fs.ts` holds, by path, the walk that finds where a
 * path really is, through its links, as the system does, the listing of a folder and where a link
 * leads.
 */
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { LINK_LIMIT, MADE_MODE, MAY, NS_IN_MS, refused, statsOf } from './memory-fs-entry.ts';
import type { Entry, Held, Listed, ReaddirOptions } from './memory-fs-entry.ts';

/** The nanoseconds in a microsecond. */
const NS_IN_US = 1000n;

/** The entries by path, with the names in each folder kept apart, so a listing reads only its own. */
export class EntryTree {
  private readonly entries = new Map<string, Entry>();
  private readonly inFolder = new Map<string, Set<string>>();
  private lastInode = 0n;
  /** The clock's millisecond at the last change, and the time that the change got, in nanoseconds. */
  private lastChange = { ms: 0, ns: 0n };
  /** Whether names that differ only in case are apart. A Mac's disk usually keeps them together. */
  keepsCase = true;

  /** Makes the top folder. */
  constructor() {
    this.make(sep, { kind: 'folder' });
  }

  /** Puts a new entry that holds `held` at a path, with a new inode and `mode`, written now. */
  make(at: string, held: Held, mode: number = MADE_MODE[held.kind]): Entry {
    this.lastInode += 1n;
    const now = Date.now();
    const entry = {
      ...held,
      mode,
      ino: this.lastInode,
      bornMs: now,
      writtenMs: now,
      changedNs: this.changeTime(),
    };
    this.set(at, entry);
    return entry;
  }

  /**
   * The time of a change now, in nanoseconds. It is at least a microsecond after the last one, so
   * two changes have two times, as on a disk. When the clock is set back, the time follows it.
   */
  private changeTime(): bigint {
    const ms = Date.now();
    const now = BigInt(ms) * NS_IN_MS;
    const next = this.lastChange.ns + NS_IN_US;
    const ns = ms < this.lastChange.ms || now > next ? now : next;
    this.lastChange = { ms, ns };
    return ns;
  }

  /** Changes an entry in place, so an open file on it sees the change. */
  change(entry: Entry, to: { bytes?: Uint8Array; mode?: number; writtenMs?: number } = {}): void {
    Object.assign(entry, to, { changedNs: this.changeTime() });
  }

  /**
   * Throws unless the folder that holds `at` lets the app change its names. `real` has found that
   * folder already.
   */
  mayChange(at: string, syscall: string, path: string): void {
    const folder = this.get(dirname(at))!;
    if ((folder.mode & MAY.write) === 0) {
      throw refused('EACCES', syscall, path);
    }
  }

  /** The entry at a path where it really is, if any. */
  get(at: string): Entry | undefined {
    return this.entries.get(at);
  }

  /** Puts an entry at a path, and its name in its folder's names. */
  set(at: string, entry: Entry): void {
    if (at !== sep) {
      const names = this.inFolder.get(dirname(at)) ?? new Set<string>();
      this.inFolder.set(dirname(at), names.add(basename(at)));
    }
    this.entries.set(at, entry);
  }

  /** Takes the entry at a path away for good. A file with another name left has changed. */
  remove(at: string, entry: Entry): void {
    this.change(entry);
    this.delete(at);
  }

  /** Takes the entry at a path away, and its name from its folder's names. */
  delete(at: string): void {
    this.entries.delete(at);
    this.inFolder.get(dirname(at))?.delete(basename(at));
    this.inFolder.delete(at);
  }

  /** The names in the folder at `at`, in order. */
  namesAt(at: string): string[] {
    return [...(this.inFolder.get(at) ?? [])].toSorted();
  }

  /** What is at `at` and under it. */
  under(at: string): [string, Entry][] {
    const inside = this.namesAt(at).flatMap((name) => this.under(join(at, name)));
    return [[at, this.entries.get(at)!], ...inside];
  }

  /** The path of a name in a folder, in the case the disk keeps it in where it keeps no case apart. */
  private named(at: string, part: string): string {
    const exact = join(at, part);
    if (this.keepsCase || this.entries.has(exact)) {
      return exact;
    }
    const name = this.namesAt(at).find((each) => each.toLowerCase() === part.toLowerCase());
    return name === undefined ? exact : join(at, name);
  }

  /**
   * Where a path really is, through each link on the way, and through the last one unless
   * `followLast` is false. Only the last part may be missing. Each folder on the way must let the
   * app look inside it. Past `LINK_LIMIT` links in a row, it refuses as the system does.
   */
  real(path: string, syscall: string, followLast = true, links = 0): string {
    if (links > LINK_LIMIT) {
      throw refused('ELOOP', syscall, path);
    }
    const parts = resolve(path).split(sep).filter(Boolean);
    let at: string = sep;
    for (const [index, part] of parts.entries()) {
      const here = this.entries.get(at);
      if (here === undefined) {
        throw refused('ENOENT', syscall, path);
      }
      if (here.kind !== 'folder') {
        throw refused('ENOTDIR', syscall, path);
      }
      if ((here.mode & MAY.search) === 0) {
        throw refused('EACCES', syscall, path);
      }
      const named = this.named(at, part);
      const entry = this.entries.get(named);
      const last = index === parts.length - 1;
      if (entry?.kind === 'link' && (followLast || !last)) {
        at = this.real(resolve(at, entry.to), syscall, true, links + 1);
      } else {
        at = named;
      }
    }
    return at;
  }

  /** What is at a path, and where it really is. */
  found(path: string, syscall: string, followLast = true): { at: string; entry: Entry } {
    const at = this.real(path, syscall, followLast);
    const entry = this.entries.get(at);
    if (entry === undefined) {
      throw refused('ENOENT', syscall, path);
    }
    return { at, entry };
  }

  /**
   * What is in a folder, and with `recursive` in every folder under it, by the path asked for.
   * Each folder must let the app read it.
   */
  private listed(path: string, recursive: boolean): Listed[] {
    const { at, entry } = this.found(path, 'scandir');
    if (entry.kind !== 'folder') {
      throw refused('ENOTDIR', 'scandir', path);
    }
    if ((entry.mode & MAY.read) === 0) {
      throw refused('EACCES', 'scandir', path);
    }
    return this.namesAt(at).flatMap((name) => {
      const inside: Listed = { name, parentPath: path, entry: this.get(join(at, name))! };
      return recursive && inside.entry.kind === 'folder'
        ? [inside, ...this.listed(join(path, name), true)]
        : [inside];
    });
  }

  /** The path under a folder of each entry in it, and with `recursive` in every folder under it. */
  paths(path: string, recursive: boolean): string[] {
    return this.listed(path, recursive).map(({ name, parentPath }) =>
      relative(path, join(parentPath, name)),
    );
  }

  /** Where the link at a path leads, as `readlink` gives it: a path that is no link refuses. */
  readlink(path: string): string {
    const { entry } = this.found(path, 'readlink', false);
    if (entry.kind !== 'link') {
      throw refused('EINVAL', 'readlink', path);
    }
    return entry.to;
  }

  /** What `readdir` gives: names, paths under the folder, or entries. */
  readdir(path: string, options: ReaddirOptions) {
    const recursive = options.recursive === true;
    if (options.withFileTypes !== true) {
      return this.paths(path, recursive);
    }
    return this.listed(path, recursive).map(({ name, parentPath, entry }) => ({
      name,
      parentPath,
      ...statsOf(entry),
    }));
  }
}
