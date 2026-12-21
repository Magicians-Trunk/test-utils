/**
 * The open files of the folder tree that `memory-fs.ts` holds: what each flag of `open` lets a file
 * do, and where its next read or write starts.
 */
import { bytesOf, MADE_MODE, MAY, refused, UMASK } from './memory-fs-entry.ts';
import type { Entry } from './memory-fs-entry.ts';
import type { EntryTree } from './memory-fs-tree.ts';

/** What `open` takes: a flag by its name, or as the `O_` bits of `node:fs`. `null` is `r`. */
export type OpenFlags = string | number | null;

/** The flags that `open` takes, as Node lists them. */
const FLAGS = new Set(
  'r rs sr r+ rs+ sr+ w wx xw w+ wx+ xw+ a ax xa a+ ax+ xa+ as sa as+ sa+'.split(' '),
);

/** What the flags of `open` say of a file. */
interface OpenWay {
  /** Whether the open file can be read. */
  reads: boolean;
  /** Whether the open file can be written. */
  writes: boolean;
  /** Whether each write goes to the end of the file. */
  appends: boolean;
  /** Whether a file that is not there is made. */
  makes: boolean;
  /** Whether a file that is there is emptied. */
  empties: boolean;
  /** Whether a path that is taken is refused. */
  excludes: boolean;
  /** Whether a link at the end of the path is followed. */
  follows: boolean;
  /** Whether anything but a folder is refused. */
  foldersOnly: boolean;
}

/** What the `O_` bits of `flags` say. Any others change nothing on a disk in memory. */
function wayOfBits(flags: number, path: string, syscall: string): OpenWay {
  // A test may put this disk in the place of `node:fs`, so the bits come from the module itself.
  const { constants } = process.getBuiltinModule('node:fs');
  const access = flags & (constants.O_WRONLY | constants.O_RDWR);
  if (access === (constants.O_WRONLY | constants.O_RDWR)) {
    throw refused('EINVAL', syscall, path);
  }
  const has = (bit: number) => (flags & bit) !== 0;
  const makes = has(constants.O_CREAT);
  const excludes = makes && has(constants.O_EXCL);
  return {
    reads: access !== constants.O_WRONLY,
    writes: access !== constants.O_RDONLY,
    appends: has(constants.O_APPEND),
    makes,
    empties: has(constants.O_TRUNC),
    excludes,
    follows: !excludes && !has(constants.O_NOFOLLOW),
    foldersOnly: has(constants.O_DIRECTORY),
  };
}

/** What `flags` say, where Node takes them. Any others throw, as in Node. */
function wayOf(flags: string): OpenWay {
  if (!FLAGS.has(flags)) {
    throw Object.assign(new TypeError(`The argument 'flags' is invalid. Received '${flags}'`), {
      code: 'ERR_INVALID_ARG_VALUE',
    });
  }
  const reads = flags.includes('r');
  const both = flags.includes('+');
  const excludes = flags.includes('x');
  return {
    reads: reads || both,
    writes: !reads || both,
    appends: flags.includes('a'),
    makes: !reads,
    empties: flags.includes('w'),
    excludes,
    follows: !excludes,
    foldersOnly: false,
  };
}

/**
 * An open file. It stays on its file when the file moves or goes, as a file descriptor does, and
 * each write starts where the last one ended.
 */
export class OpenFile {
  private readonly tree: EntryTree;
  private readonly entry: Entry;
  private readonly path: string;
  private readonly way: OpenWay;
  private position = 0;
  private closed = false;

  constructor(tree: EntryTree, entry: Entry, path: string, way: OpenWay) {
    this.tree = tree;
    this.entry = entry;
    this.path = path;
    this.way = way;
  }

  /**
   * Writes `held` where the last write ended, or at the end of a file opened to add to. A write of no
   * bytes changes nothing, through any flag.
   */
  write(held: Uint8Array | string): void {
    if (this.closed) {
      throw refused('EBADF', 'write', this.path);
    }
    const added = bytesOf(held);
    if (added.length === 0) {
      return;
    }
    if (!this.way.writes || this.entry.kind !== 'file') {
      throw refused('EBADF', 'write', this.path);
    }
    const old = this.entry.bytes;
    const start = this.way.appends ? old.length : this.position;
    const bytes = new Uint8Array(Math.max(old.length, start + added.length));
    bytes.set(old);
    bytes.set(added, start);
    this.tree.change(this.entry, { bytes, writtenMs: Date.now() });
    this.position = start + added.length;
  }

  /**
   * Reads at most `length` bytes into `buffer` at `offset`, and says how many: none at the end. It
   * reads from `position`. With none, `null` or -1, it reads from where the last read or write ended.
   */
  read(buffer: Uint8Array, offset: number, length: number, position?: number | null) {
    if (this.closed || !this.way.reads) {
      throw refused('EBADF', 'read', this.path);
    }
    if (this.entry.kind !== 'file') {
      throw refused('EISDIR', 'read', this.path);
    }
    const moves = position === undefined || position === null || position === -1;
    const start = moves ? this.position : position;
    const piece = this.entry.bytes.subarray(start, start + length);
    buffer.set(piece, offset);
    if (moves) {
      this.position += piece.length;
    }
    return { bytesRead: piece.length };
  }

  /** Done at once, as each write is. */
  sync(): void {
    if (this.closed) {
      throw refused('EBADF', 'fsync', this.path);
    }
  }

  /** Closes the file, which then refuses each read, write and sync. */
  close(): void {
    this.closed = true;
  }
}

/**
 * Opens the file at a path of `tree` as `flags` say, or a folder to read. A file it makes takes
 * `mode`, less the system's mask. The refusals name `syscall`.
 */
export function openOn(
  tree: EntryTree,
  path: string,
  flags: OpenFlags = 'r',
  mode: number = MADE_MODE.file,
  syscall = 'open',
): OpenFile {
  const way = typeof flags === 'number' ? wayOfBits(flags, path, syscall) : wayOf(flags ?? 'r');
  const at = tree.real(path, syscall, way.follows);
  const there = tree.get(at);
  if (there === undefined) {
    if (!way.makes) {
      throw refused('ENOENT', syscall, path);
    }
    tree.mayChange(at, syscall, path);
    const made = tree.make(at, { kind: 'file', bytes: new Uint8Array() }, mode & ~UMASK);
    return new OpenFile(tree, made, path, way);
  }
  if (way.excludes) {
    throw refused('EEXIST', syscall, path);
  }
  if (there.kind === 'link') {
    throw refused('ELOOP', syscall, path);
  }
  if (there.kind !== 'folder' && way.foldersOnly) {
    throw refused('ENOTDIR', syscall, path);
  }
  const changes = way.writes || way.empties;
  if (there.kind === 'folder' && changes) {
    throw refused('EISDIR', syscall, path);
  }
  const needs = (way.reads ? MAY.read : 0) | (changes ? MAY.write : 0);
  if ((there.mode & needs) !== needs) {
    throw refused('EACCES', syscall, path);
  }
  if (way.empties) {
    tree.change(there, { bytes: new Uint8Array(), writtenMs: Date.now() });
  }
  return new OpenFile(tree, there, path, way);
}
