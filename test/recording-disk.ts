/**
 * A `MemoryDisk` that wraps a second disk in memory, in the place of the real one. So no call of a
 * test reaches the host's disk, whichever side it goes to, and the test sees which side got it.
 */
import { ReadStream, Utf8Stream, WriteStream } from 'node:fs';
import type * as realFs from 'node:fs';
import type * as realPromises from 'node:fs/promises';
import { MemoryDisk } from '../src/memory-disk/memory-disk.ts';
import { memoryFs } from '../src/memory-fs/memory-fs.ts';

/**
 * What the second disk's descriptors are above those that the recorder gives. Both disks in memory
 * count theirs down from 2 ** 31, and a real descriptor is a small number.
 */
const ABOVE_REAL = 2 ** 30;

/** `call`, which adds its name to `calls` each time, with what hangs on it. */
function recorded(name: string, call: object, calls: string[]): object {
  const recording = (...args: unknown[]): unknown => {
    calls.push(name);
    const [first, ...rest] = args;
    const own = typeof first === 'number' ? [first + ABOVE_REAL, ...rest] : args;
    const answer: unknown = Reflect.apply(Object(call), undefined, own);
    return name === 'openSync' ? Number(answer) - ABOVE_REAL : answer;
  };
  const native: unknown = Reflect.get(call, 'native');
  return typeof native === 'function'
    ? Object.assign(recording, { native: recorded(`${name}.native`, native, calls) })
    : recording;
}

/** A module whose calls each add their names to `calls`. Its classes stay as they are. */
const recording = (module: object, calls: string[]): object =>
  Object.fromEntries(
    Object.entries(module).map(([name, held]: [string, unknown]) => [
      name,
      typeof held === 'function' && /^[a-z]/u.test(name) ? recorded(name, held, calls) : held,
    ]),
  );

/**
 * Node's own classes of streams, on the disk that `calls` is in place of the real one. Each adds its
 * name to `reached` when it opens what it opens there, made by its call too.
 */
function recordedStreams(calls: object, reached: string[]) {
  const onHost = (own: typeof ReadStream | typeof WriteStream | typeof Utf8Stream, at: number) =>
    new Proxy(own, {
      construct: (made, args, self) => {
        const options = Object(args[at]);
        if (options.fs) {
          return Reflect.construct(made, args, self);
        }
        reached.push(own.name);
        return Reflect.construct(
          made,
          [...args.slice(0, at), { ...options, fs: calls }, ...args.slice(at + 1)],
          self,
        );
      },
    });
  const [reads, writes] = [onHost(ReadStream, 1), onHost(WriteStream, 1)];
  return {
    ReadStream: reads,
    WriteStream: writes,
    Utf8Stream: onHost(Utf8Stream, 0),
    createReadStream: (...args: unknown[]): unknown => Reflect.construct(reads, args),
    createWriteStream: (...args: unknown[]): unknown => Reflect.construct(writes, args),
  };
}

/** A disk under `root`, the disk that it wraps, and the names of the calls that reach that one. */
export function recordingDisk(root: string) {
  const host = memoryFs();
  const calls: string[] = [];
  // The host disk answers as node's modules do, and memfs types each call more loosely.
  const promises: typeof realPromises = Object(recording(host.calls, calls));
  const fs: typeof realFs = Object({
    ...recording(host.syncCalls, calls),
    ...recordedStreams(host.syncCalls, calls),
    promises,
  });
  const memory = new MemoryDisk(root);
  return { memory, host, real: fs, calls, disk: memory.promises(promises), sync: memory.sync(fs) };
}
