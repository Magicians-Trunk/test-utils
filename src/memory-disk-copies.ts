/** The copies of `MemoryDisk` from the real disk into memory, which answer as node's own do. */
import { dirname, join, resolve } from 'node:path';
import type { CopyOptions, Stats } from 'node:fs';
import type { MemoryNodeFs } from '@magicians/filesystem/memory-node-fs';

type Promises = typeof import('node:fs/promises');
type MemoryCalls = MemoryNodeFs['fs'];

/** A `cp` under way: the disk that it reads, the one that it writes, and its options. */
interface Copy {
  real: Promises;
  fs: MemoryCalls;
  options: CopyOptions;
}

/** The part of a mode that `chmod` sets, without the bits of the kind of entry. */
const PERMISSIONS = 0o7777;

/** The options of `cp` that a copy from the real disk follows. */
const FOLLOWED = new Set(['recursive', 'filter', 'force', 'errorOnExist']);

/** What `cp` throws, with node's text: what is wrong, the system's code for it, and why. */
const copyRefused = (code: string, wrong: string, system: string, why: string, path: string) =>
  Object.assign(new Error(`${wrong}: cp returned ${system} (${why}) ${path}`), { code, path });

/** Puts a file from the real disk at `to`, with its mode, as `copyFile` does with `flags`. */
export function put(fs: MemoryCalls, to: string, held: Uint8Array, mode: number, flags = 0): void {
  const exclusive = (flags & fs.constants.COPYFILE_EXCL) !== 0;
  fs.writeFileSync(to, held, { flag: exclusive ? 'wx' : 'w' });
  fs.chmodSync(to, mode & PERMISSIONS);
}

/** Refuses a folder over what is no folder, and the other way round. */
function refuseOtherKind(from: string, isFolder: boolean, to: string, overFolder: boolean): void {
  if (isFolder && !overFolder) {
    const why = `cannot overwrite non-directory ${to} with directory ${from}`;
    const wrong = 'Cannot overwrite non-directory with directory';
    throw copyRefused('ERR_FS_CP_DIR_TO_NON_DIR', wrong, 'EISDIR', why, to);
  }
  if (!isFolder && overFolder) {
    const why = `cannot overwrite directory ${to} with non-directory ${from}`;
    const wrong = 'Cannot overwrite directory with non-directory';
    throw copyRefused('ERR_FS_CP_NON_DIR_TO_DIR', wrong, 'ENOTDIR', why, to);
  }
}

/** Whether a copy goes over what is there: with `force`, or else not, or a refusal if so asked. */
function goesOver({ options }: Copy, to: string): boolean {
  if (options.force === false && options.errorOnExist === true) {
    const wrong = 'Target already exists';
    throw copyRefused('ERR_FS_CP_EEXIST', wrong, 'EEXIST', `${to} already exists`, to);
  }
  return options.force !== false;
}

/** Copies a link, in the place of a link and of nothing else, whatever `force` says. */
async function copyLink({ real, fs }: Copy, from: string, to: string): Promise<void> {
  const leads = resolve(dirname(from), await real.readlink(from));
  if (fs.lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) {
    fs.unlinkSync(to);
  }
  fs.symlinkSync(leads, to);
}

/** Copies a file, in the place of a file or a link that is there. */
async function copyFile(copy: Copy, from: string, to: string, mode: number, taken: boolean) {
  if (taken && !goesOver(copy, to)) {
    return;
  }
  const held = await copy.real.readFile(from);
  copy.fs.rmSync(to, { force: true });
  put(copy.fs, to, held, mode);
}

/** Copies a folder with all in it. */
async function copyFolder(copy: Copy, from: string, to: string, mode: number, taken: boolean) {
  if (copy.options.recursive !== true) {
    const why = `${from} is a directory (not copied)`;
    throw copyRefused('ERR_FS_EISDIR', 'Path is a directory', 'EISDIR', why, from);
  }
  if (taken) {
    goesOver(copy, to);
  } else {
    copy.fs.mkdirSync(to);
  }
  for (const name of await copy.real.readdir(from)) {
    await copyEntry(copy, join(from, name), join(to, name));
  }
  // A folder that was there keeps its mode. A new one gets it last, as it can shut out a write.
  if (!taken) {
    copy.fs.chmodSync(to, mode & PERMISSIONS);
  }
}

/** Copies what is at `from`, unless the filter leaves it out, and with it all under it. */
async function copyEntry(copy: Copy, from: string, to: string, above?: string): Promise<void> {
  const { real, fs, options } = copy;
  if (options.filter && !(await options.filter(from, to))) {
    return;
  }
  const stats: Stats = await real.lstat(from);
  const there = fs.lstatSync(to, { throwIfNoEntry: false });
  if (there) {
    refuseOtherKind(from, stats.isDirectory(), to, there.isDirectory());
  }
  if (above !== undefined) {
    fs.mkdirSync(above, { recursive: true });
  }
  if (stats.isSymbolicLink()) {
    await copyLink(copy, from, to);
    return;
  }
  const copied = stats.isDirectory() ? copyFolder : copyFile;
  await copied(copy, from, to, stats.mode, there !== undefined);
}

/**
 * Copies `from` on the real disk to `to` in memory, as `cp` does with `recursive`, `filter`,
 * `force` and `errorOnExist`. It fails any other option by its name.
 */
export async function copyIn(
  real: Promises,
  fs: MemoryCalls,
  from: string,
  to: string,
  options: CopyOptions = {},
): Promise<void> {
  for (const [option, value] of Object.entries(options)) {
    if (!FOLLOWED.has(option) && value !== undefined) {
      throw new Error(
        `The memory disk does not follow the option ${option} of cp from the real disk.`,
      );
    }
  }
  await copyEntry({ real, fs, options }, from, to, dirname(to));
}
