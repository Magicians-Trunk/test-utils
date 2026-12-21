/**
 * A disk in memory under one made-up folder, which a test file puts in the place of `node:fs` and
 * `node:fs/promises`. A call whose path is under the folder, or is a folder above it or a name in
 * one, works on `memoryNodeFs` of `@magicians/filesystem`, which answers as node does. There a
 * folder above holds only the way down, and a call that makes another name in one fails. Any other
 * call reaches the module it wraps, the real disk in a test. So a test of code that runs on the
 * real disk waits on no disk, reads nothing of the host's folders above it, and still reads the
 * files it ships with. A path counts in each form that node takes: text, bytes or a file URL,
 * absolute or from the working folder.
 *
 *   const disk = new MemoryDisk(join(sep, 'memory-disk'));
 *   vi.mock('node:fs/promises', async (original) => disk.promises(await original()));
 *
 * `cp`, `copyFile` and `copyFileSync` also copy from the real disk into memory. No other call goes
 * from one disk to the other, and none copies out of memory: each fails. So does a call that memory
 * does not answer. The classes of `node:fs` stay those of the real module. One that opens a path,
 * such as `ReadStream`, opens a path in the folder in memory.
 *
 * @module memory-disk
 */
import { dirname, isAbsolute, normalize, resolve } from 'node:path';
import { promisify } from 'node:util';
import { memoryNodeFs } from '@magicians/filesystem/memory-node-fs';
import { copyIn, put } from './memory-disk-copies.ts';
import { isBeside, isIn, pathOf, textOf } from './memory-disk-paths.ts';
import { streamsOf } from './memory-disk-streams.ts';
import type { Opened } from './memory-disk-streams.ts';
import type { CopyOptions } from 'node:fs';

type Call = (...args: never[]) => unknown;
type Promises = typeof import('node:fs/promises');

/** What `copyFileSync` reads of the real disk, for a file it copies in. */
export interface SyncReader {
  /** The bytes of the file at `path`, read at once. */
  readFileSync(path: string | URL): Uint8Array;
  /** The mode of the file at `path`, read at once. */
  statSync(path: string | URL): { mode: number } | undefined;
}

/** What a call asks of the disk. */
interface Asked {
  /** Whether its paths are in memory, or are not, in order. A call of no path has none. */
  held: boolean[];
  /** Its arguments, each path an absolute, plain one. */
  args: unknown[];
  /** The path at which it can make a name. */
  makes?: string | undefined;
}

/** A call of the wrapped module, and what answers it in its place. */
interface Routed {
  name: string;
  call: object;
  /** What the call is on, as its `this`. */
  owner: object;
  /** Memory's own call, read at each call, so a call after `reset` reaches the new disk. */
  answer: () => unknown;
  /** What copies from the real disk into memory, for a call that does. */
  copy?: Call | undefined;
  /** Whether it gives a promise of its answer. */
  isPromised: boolean;
}

/** The calls that copy, whose first path can be on the real disk. */
const COPIES = new Set(['copyFile', 'cp']);

/** The calls whose second argument is a path too. That of `symlink` is its only one. */
const TWO_PATHS = new Set(['rename', 'link', ...COPIES]);

/** The calls that make a name at their last path. `open` makes one with some flags. */
const MAKERS = new Set([
  'appendFile',
  'createWriteStream',
  'mkdir',
  'mkdtemp',
  'symlink',
  'writeFile',
  ...TWO_PATHS,
]);

/** The calls of `node:fs/promises` that give an iterator, and no promise. */
const ITERATED = new Set(['glob', 'watch']);

/** A number past every file descriptor of the host. Memory counts its own down from 2 ** 31. */
const LAST_REAL_DESCRIPTOR = 2 ** 30;

/** The calls that give a stream, and the class of each. */
const STREAM_CLASSES = { createReadStream: 'ReadStream', createWriteStream: 'WriteStream' };

/** What the system puts after the prefix of a temporary folder. */
const TEMPORARY = 'XXXXXX';

/** The name of a call's promise form. */
const plain = (name: string) => name.replace(/Sync$/u, '');

/** A pattern of a search, whose path is a plain one when it is absolute. */
const plainPattern = (given: unknown): string =>
  isAbsolute(String(given)) ? normalize(String(given)) : String(given);

/** Where a path of a call is, for a call that goes from one disk to the other. */
const placeOf = (path: unknown, held: boolean | undefined): string =>
  `${String(path)}, ${held ? 'in memory' : 'on the real disk'}`;

/** A disk in memory under `root`, made empty with `reset`. */
export class MemoryDisk {
  private disk = memoryNodeFs();

  /** The made-up folder the disk holds, as an absolute, plain path. */
  readonly root: string;

  constructor(root: string) {
    if (!isAbsolute(root)) {
      throw new Error(`The folder of a memory disk is an absolute path, and ${root} is not.`);
    }
    this.root = resolve(root);
    this.reset();
  }

  /** Empties the disk: only its own folder and the folders above it are there. */
  reset(): void {
    this.disk = memoryNodeFs();
    this.disk.fs.mkdirSync(this.root, { recursive: true });
  }

  /**
   * Whether a path is the disk's: its folder, one under or above it, or a name in a folder above
   * it, such as the `.git` that a walk up looks for. So a walk up from the disk reads nothing of
   * the real disk.
   */
  private holds(path: string | undefined): boolean {
    return path !== undefined && (isIn(this.root, path) || isIn(dirname(path), this.root));
  }

  /** What a search asks: each absolute pattern is a path, and any other goes by the `cwd`. */
  private askedOfGlob([given, options, ...rest]: unknown[]): Asked {
    const cwd = pathOf(Reflect.get(Object(options), 'cwd')) ?? resolve();
    const patterns = [given].flat().map(plainPattern);
    const done = [options, ...rest].filter((each) => typeof each === 'function');
    return {
      held: patterns.map((each) => this.holds(isAbsolute(each) ? resolve(each) : cwd)),
      args: [patterns, { ...Object(options), cwd }, ...done],
    };
  }

  /** What a call asks of the disk, by its name in the promise form. */
  private asked(name: string, args: unknown[]): Asked {
    const [first, second, ...rest] = args;
    if (typeof first === 'number') {
      return { held: [first > LAST_REAL_DESCRIPTOR], args };
    }
    if (name === 'glob') {
      return this.askedOfGlob(args);
    }
    if (name.startsWith('mkdtemp')) {
      const prefix = textOf(first);
      const makes = pathOf(prefix && `${prefix}${TEMPORARY}`);
      return { held: [this.holds(makes)], args: [prefix, ...args.slice(1)], makes };
    }
    if (name in STREAM_CLASSES && typeof Reflect.get(Object(second), 'fd') === 'number') {
      return { held: [Reflect.get(Object(second), 'fd') > LAST_REAL_DESCRIPTOR], args };
    }
    const [from, to] = [pathOf(first), pathOf(second)];
    if (name === 'symlink') {
      return { held: [this.holds(to)], args: [first, to, ...rest], makes: to };
    }
    if (TWO_PATHS.has(name)) {
      return {
        held: [this.holds(from), this.holds(to)],
        args: [from, to, ...rest],
        makes: to,
      };
    }
    return { held: [this.holds(from)], args: [from, ...args.slice(1)], makes: from };
  }

  /** Whether the flags of an `open` make a file that is not there. */
  private flagsMake(flags: unknown): boolean {
    return typeof flags === 'number'
      ? (flags & this.disk.fs.constants.O_CREAT) !== 0
      : typeof flags === 'string' && /[aw]/u.test(flags);
  }

  /** Refuses a call that makes a name beside the folder, or that copies a folder over one above. */
  private refuseBeside(name: string, { args, makes }: Asked): void {
    const isMaker = MAKERS.has(name) || (name === 'open' && this.flagsMake(args[1]));
    if (makes === undefined || !isMaker) {
      return;
    }
    if (
      isBeside(this.root, makes) ||
      (name === 'cp' && !isIn(this.root, makes) && isIn(makes, this.root))
    ) {
      throw new Error(`The memory disk makes no name beside its folder ${this.root}: ${makes}.`);
    }
  }

  /** Whether a stream opens what is the disk's. It refuses one that makes a name beside the folder. */
  private holdsOpened({ path, fd, flags }: Opened): boolean {
    if (fd !== undefined && fd !== null) {
      return typeof fd === 'number' && fd > LAST_REAL_DESCRIPTOR;
    }
    const makes = pathOf(path);
    const held = this.holds(makes);
    if (held) {
      this.refuseBeside('open', { held: [held], args: [makes, flags], makes });
    }
    return held;
  }

  /** What answers a call from one disk to the other: a copy into memory, and nothing else. */
  private crossing({ name, copy }: Routed, { args, held }: Asked): unknown {
    if (plain(name) === 'glob') {
      throw new Error(`The memory disk does not answer ${name} on both disks in one call.`);
    }
    if (copy !== undefined && held[1]) {
      return copy;
    }
    const [from, to] = [placeOf(args[0], held[0]), placeOf(args[1], held[1])];
    throw new Error(`The memory disk does not answer ${name} from ${from}, to ${to}.`);
  }

  /** Answers a call that is the disk's, or fails it by its name. */
  private answered(routed: Routed, asked: Asked): unknown {
    this.refuseBeside(plain(routed.name), asked);
    const answer = asked.held.includes(false) ? this.crossing(routed, asked) : routed.answer();
    if (typeof answer !== 'function') {
      throw new Error(`The memory disk does not answer ${routed.name}.`);
    }
    return Reflect.apply(answer, undefined, asked.args);
  }

  /**
   * A call that goes to the disk or to the real module, by its paths. It keeps what hangs on the
   * real one, such as `realpathSync.native`, and a function there goes by its paths too.
   */
  private routed(routed: Routed): object {
    const { name, call, owner, isPromised } = routed;
    const route = (...args: unknown[]): unknown => {
      const asked = this.asked(plain(name), args);
      if (!asked.held.includes(true)) {
        return Reflect.apply(Object(call), owner, args);
      }
      return isPromised
        ? (async () => this.answered(routed, asked))()
        : this.answered(routed, asked);
    };
    // A function's `prototype` is only for a class.
    for (const key of Reflect.ownKeys(call).filter(
      (each) => each !== 'prototype' && !(each in route),
    )) {
      Reflect.set(route, key, this.hung(routed, key, route));
    }
    return route;
  }

  /** What hangs on a call at `key`. `promisify` hangs a call on itself, which is then its `route`. */
  private hung(routed: Routed, key: PropertyKey, route: object): unknown {
    const held: unknown = Reflect.get(routed.call, key);
    if (typeof held !== 'function' || held === routed.call) {
      return held === routed.call ? route : held;
    }
    const answer = () => Reflect.get(Object(routed.answer()), key);
    return this.routed({ ...routed, call: held, owner: routed.call, answer });
  }

  /** `real` with each call for the disk answered from `answers`, or from `copies` into memory. */
  private wrapped<Module extends object>(
    real: Module,
    answers: () => object,
    copies: Record<string, Call>,
    promised: (name: string) => boolean,
  ): Module {
    const calls = Object.entries(real)
      // A class, such as `Stats`, stays as it is: a call in its place would make nothing.
      .filter(
        ([name, call]: [string, unknown]) => typeof call === 'function' && /^[a-z]/u.test(name),
      )
      .map(([name, call]: [string, object]) => {
        const answer = () => Reflect.get(answers(), name);
        const copy = copies[name];
        return [
          name,
          this.routed({ name, call, owner: real, answer, copy, isPromised: promised(name) }),
        ];
      });
    const module: Module = { ...real, ...Object.fromEntries(calls) };
    return { ...module, default: module };
  }

  /** `node:fs/promises`, with the disk's calls answered from memory. */
  promises(real: Promises): Promises {
    const copies = {
      cp: async (from: string, to: string, options?: CopyOptions) =>
        copyIn(real, this.disk.fs, from, to, options),
      copyFile: async (from: string, to: string, flags?: number) =>
        put(this.disk.fs, to, await real.readFile(from), (await real.stat(from)).mode, flags),
    };
    return this.wrapped(
      real,
      () => this.disk.promises,
      copies,
      (name) => !ITERATED.has(name),
    );
  }

  /** `node:fs`, with the disk's calls answered from memory, its `promises` too. */
  sync<Module extends { promises: Promises } & SyncReader>(real: Module): Module {
    const copies = {
      copyFileSync: (from: string, to: string, flags?: number) =>
        put(this.disk.fs, to, real.readFileSync(from), real.statSync(from)!.mode, flags),
    };
    const streams = streamsOf(
      real,
      () => module,
      (opened) => this.holdsOpened(opened),
    );
    const created = Object.fromEntries(
      Object.entries(STREAM_CLASSES)
        .filter(([, name]) => name in streams)
        .map(([call, name]) => [
          call,
          (...args: unknown[]) => Reflect.construct(Object(streams[name]), args),
        ]),
    );
    // `node:fs` hands out `node:fs/promises` as its `promises`, and so does the disk.
    const module: Module = this.wrapped(
      { ...real, ...streams, promises: this.promises(real.promises) },
      () => ({ ...this.answersAtOnce(), ...created }),
      copies,
      () => false,
    );
    return module;
  }

  /** Memory's `node:fs`, whose `exists` has the promise form that `promisify` reads on node's. */
  private answersAtOnce(): object {
    const { fs } = this.disk;
    const exists = Object.assign(fs.exists.bind(fs), {
      [promisify.custom]: async (path: string) => fs.existsSync(path),
    });
    return { ...fs, exists };
  }
}
