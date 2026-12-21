/**
 * The entries of the folder tree in memory that `memory-fs.ts` holds: what each holds, its mode and
 * times, what `stat`, `readFile` and `readdir` give of it, and how a call refuses.
 */
import { Buffer } from 'node:buffer';

/** What the system throws: its code, the call and the path, as Node gives them. */
export function refused(code: string, syscall: string, path: string) {
  return Object.assign(new Error(`${code}: ${syscall} '${path}'`), { code, syscall, path });
}

/** What the owner's part of a mode lets the app do: read, write, and look inside a folder. */
export const MAY = { read: 0o400, write: 0o200, search: 0o100 } as const;

/** The mode each kind of entry is made with, as the system's usual mask of 022 leaves it. */
export const MADE_MODE = { file: 0o644, folder: 0o755, link: 0o777 } as const;

/** The part of a mode that the system's usual mask takes from a mode asked for. */
export const UMASK = 0o022;

/** The bits of `stat`'s mode that give each kind of entry, which git reads with the rest. */
const KIND_BITS = { file: 0o100000, folder: 0o40000, link: 0o120000 } as const;

/** How many links in a row the system follows before it refuses with ELOOP, as Linux does. */
export const LINK_LIMIT = 40;

/** The flag of `copyFile` that refuses to copy over what is there, as `node:fs` gives it. */
export const COPYFILE_EXCL = 1;

/** An entry's kind and what it holds. */
export type Held =
  | { kind: 'file'; bytes: Uint8Array }
  | { kind: 'folder' }
  | { kind: 'link'; to: string };

/**
 * What sits at a path: what it holds, its mode, its inode, when it was made and last written, and
 * the count of its last change, which stands in for the time of the change.
 */
export type Entry = Held & {
  mode: number;
  ino: bigint;
  bornMs: number;
  writtenMs: number;
  changed: bigint;
};

/** What `stat` and `lstat` take: whether the numbers come as bigints. */
export interface StatOptions {
  bigint?: boolean;
}

/** What `readdir` takes: whether it goes into each folder, and gives entries in place of names. */
export interface ReaddirOptions {
  recursive?: boolean;
  withFileTypes?: boolean;
}

/** What `rm` takes: whether it says nothing of what is not there, and takes a folder whole. */
export interface RmOptions {
  force?: boolean;
  recursive?: boolean;
}

/** What `readFile` takes after its path: an encoding, alone or in its options, or none. */
export type ReadOptions = { encoding?: BufferEncoding | null } | BufferEncoding | null;

export const bytesOf = (held: Uint8Array | string) =>
  typeof held === 'string' ? new TextEncoder().encode(held) : new Uint8Array(held);

/**
 * Copies `bytes` from `position` into `buffer` at `offset`, at most `length` of them, as a read of
 * an open file does, and says how many it copied: none at the end.
 */
export function readInto(
  bytes: Uint8Array,
  buffer: Uint8Array,
  offset: number,
  length: number,
  position: number,
) {
  const piece = bytes.subarray(position, position + length);
  buffer.set(piece, offset);
  return { bytesRead: piece.length };
}

/** The text `bytes` hold, or the bytes, as `readFile` gives them with and without an encoding. */
export function readAs(bytes: Uint8Array, options?: ReadOptions) {
  const encoding = typeof options === 'string' ? options : options?.encoding;
  return encoding ? Buffer.from(bytes).toString(encoding) : Buffer.from(bytes);
}

const NS_IN_MS = 1_000_000n;

/** What `lstat` and `stat` give: the kind of entry, its mode, size, inode and times. */
export function statsOf(entry: Entry, options: StatOptions = {}) {
  const kinds = {
    /** Whether it is a file. */
    isFile: () => entry.kind === 'file',
    /** Whether it is a folder. */
    isDirectory: () => entry.kind === 'folder',
    /** Whether it is a link. */
    isSymbolicLink: () => entry.kind === 'link',
  };
  const mode = KIND_BITS[entry.kind] | entry.mode;
  const size =
    entry.kind === 'file' ? entry.bytes.byteLength : entry.kind === 'link' ? entry.to.length : 0;
  if (options.bigint !== true) {
    return {
      ...kinds,
      mode,
      size,
      ino: Number(entry.ino),
      dev: 1,
      uid: 0,
      gid: 0,
      mtimeMs: entry.writtenMs,
      ctimeMs: Number(entry.changed),
      birthtimeMs: entry.bornMs,
    };
  }
  return {
    ...kinds,
    mode: BigInt(mode),
    size: BigInt(size),
    ino: entry.ino,
    mtimeMs: BigInt(entry.writtenMs),
    mtimeNs: BigInt(entry.writtenMs) * NS_IN_MS,
    ctimeMs: entry.changed,
    ctimeNs: entry.changed * NS_IN_MS,
    birthtimeMs: BigInt(entry.bornMs),
  };
}

/** One entry of a folder as `readdir` lists it, by the path of the folder that it was asked for. */
export interface Listed {
  name: string;
  parentPath: string;
  entry: Entry;
}
