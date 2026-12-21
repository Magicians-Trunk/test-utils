/**
 * The classes of `node:fs` that open a path of their own, for `MemoryDisk`. Each stays node's own
 * class, so `instanceof` answers as it does for node. Node gives each one an `fs` option, the calls
 * that it works with, which is how a stream works in memory.
 */

type StreamClass = abstract new (...args: never[]) => object;

/** What a stream opens. */
export interface Opened {
  path: unknown;
  /** The descriptor that it takes in place of a path, or nothing. */
  fd: unknown;
  flags: unknown;
}

/** How a class takes what it opens. */
interface Taking {
  /** Where its options are among its arguments. */
  options: number;
  opened: (options: object, path: unknown) => Opened;
  /** Whether a stream can open a second path later, which can be on the other disk. */
  reopens?: boolean;
}

/** The option of a stream at `name`, or nothing. */
const option = (options: object, name: string): unknown => Reflect.get(options, name);

/** How a class whose first argument is its path takes it, with `flags` when the options have none. */
const byPath = (flags: string): Taking => ({
  options: 1,
  opened: (options, path) => ({
    path,
    fd: option(options, 'fd'),
    flags: option(options, 'flags') ?? flags,
  }),
});

const [reading, writing] = [byPath('r'), byPath('w')];

/** The classes that open a path, by name. Two of them have an older name too. */
const STREAMS: Record<string, Taking> = {
  ReadStream: reading,
  FileReadStream: reading,
  WriteStream: writing,
  FileWriteStream: writing,
  Utf8Stream: {
    options: 0,
    opened: (options) => ({
      path: option(options, 'dest'),
      fd: option(options, 'fd'),
      flags: 'a',
    }),
    reopens: true,
  },
};

/**
 * The classes of `real` that open a path. A stream takes `calls` as its `fs` when `isHeld` says that
 * memory has what it opens, or when it can open a second path later. `calls` go to one disk or the
 * other by their paths. Any other stream is as `real` makes it. So is one with an `fs` of its own.
 */
export function streamsOf(
  real: object,
  calls: () => object,
  isHeld: (opened: Opened) => boolean,
): Record<string, StreamClass> {
  const routed = (taking: Taking, args: unknown[]): unknown[] => {
    const { options: at, opened, reopens = false } = taking;
    const given = args[at];
    // A text in place of the options is the encoding.
    const options = typeof given === 'string' ? { encoding: given } : Object(given);
    if (option(options, 'fs')) {
      return args;
    }
    const held = isHeld(opened(options, args[0]));
    if (!held && !reopens) {
      return args;
    }
    return [...args.slice(0, at), { ...options, fs: calls() }, ...args.slice(at + 1)];
  };
  return Object.fromEntries(
    Object.entries(STREAMS)
      .filter(([name]) => typeof Reflect.get(real, name) === 'function')
      .map(([name, taking]) => [
        name,
        new Proxy(Reflect.get(real, name), {
          construct: (own, args, made) => Reflect.construct(own, routed(taking, args), made),
          // Node also takes a call with no `new`.
          apply: (own, self, args) => Reflect.apply(own, self, routed(taking, args)),
        }),
      ]),
  );
}
