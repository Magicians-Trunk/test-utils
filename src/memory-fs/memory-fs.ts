/**
 * A disk in memory for tests that wait on no real disk: `memoryNodeFs` of `@magicians/filesystem`,
 * which answers as node does, with the helpers that a test makes and checks its files with. Its
 * `calls` stand in for `node:fs/promises`, and isomorphic-git takes them in its `fs`. Its
 * `syncCalls` stand in for `node:fs`.
 *
 * @module memory-fs
 */
import { join, sep } from 'node:path';
import { getSystemErrorMap } from 'node:util';
import { memoryNodeFs } from '@magicians/filesystem/memory-node-fs';
import type { MemoryNodeFs } from '@magicians/filesystem/memory-node-fs';

/**
 * What the system throws for a call on a path, with node's text, for a call that a test makes fail.
 * `code` is one of the system's, such as `EACCES`.
 */
export function refused(code: string, syscall: string, path: string) {
  const [errno, [, text]] = [...getSystemErrorMap()].find(([, [name]]) => name === code)!;
  const message = `${code}: ${text}, ${syscall} '${path}'`;
  return Object.assign(new Error(message), { errno, code, syscall, path });
}

/** A disk with only its top folder, `/`. */
export class MemoryFs {
  private readonly disk = memoryNodeFs();
  private folders = 0;

  /** The calls of `node:fs/promises` on this disk, for `vi.mock` or isomorphic-git. */
  readonly calls: MemoryNodeFs['promises'] = this.disk.promises;

  /** The calls of `node:fs` on this disk, for `vi.mock`. */
  readonly syncCalls: MemoryNodeFs['fs'] = this.disk.fs;

  /** A new empty folder, as a test's own. */
  folder(): string {
    this.folders += 1;
    const path = join(sep, `folder-${this.folders}`);
    this.mkdir(path);
    return path;
  }

  /** Makes a folder and those on the way. */
  mkdir(path: string): void {
    this.syncCalls.mkdirSync(path, { recursive: true });
  }

  /** Writes a file in a folder that is there. */
  write(path: string, held: Uint8Array | string): void {
    this.syncCalls.writeFileSync(path, held);
  }

  /** Makes a link at a path where nothing is, to where it leads. */
  link(to: string, path: string): void {
    this.syncCalls.symlinkSync(to, path);
  }

  /** Sets the mode of what is at a path, through any link. */
  chmod(path: string, mode: number): void {
    this.syncCalls.chmodSync(path, mode);
  }

  /** Whether the disk keeps names apart that differ only in case. A Mac's usually does not. */
  keepCaseApart(keeps: boolean): void {
    this.disk.ignoreCase(!keeps);
  }

  /** What a file holds, as text, through any link. */
  text(path: string): string {
    return new TextDecoder().decode(Buffer.from(this.syncCalls.readFileSync(path)));
  }

  /** Whether anything is at a path, through any link: not when a folder on the way is gone. */
  has(path: string): boolean {
    return this.syncCalls.existsSync(path);
  }

  /**
   * The names in a folder, in order, and with `recursive` the paths of all under it. It goes into no
   * linked folder, where a recursive `readdirSync` does.
   */
  names(path: string, recursive = false): string[] {
    const names = this.syncCalls.readdirSync(path).map(String);
    const under = names.filter(
      (name) => recursive && this.syncCalls.lstatSync(join(path, name)).isDirectory(),
    );
    return [
      ...names,
      ...under.flatMap((name) =>
        this.names(join(path, name), true).map((each) => join(name, each)),
      ),
    ].toSorted();
  }
}

/** A disk with only its top folder, `/`. */
export const memoryFs = (): MemoryFs => new MemoryFs();
