/**
 * A `MemoryDisk` that wraps a second disk in memory, in the place of the real one. So no call of a
 * test reaches the host's disk, whichever side it goes to, and the test sees which side got it.
 */
import type * as realFs from 'node:fs';
import type * as realPromises from 'node:fs/promises';
import { MemoryDisk } from '../src/memory-disk.ts';
import { memoryFs } from '../src/memory-fs.ts';

/** `call`, which adds its name to `calls` each time, with what hangs on it. */
function recorded(name: string, call: object, calls: string[]): object {
  const recording = (...args: unknown[]): unknown => {
    calls.push(name);
    return Reflect.apply(Object(call), undefined, args);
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

/** A disk under `root`, the disk that it wraps, and the names of the calls that reach that one. */
export function recordingDisk(root: string) {
  const host = memoryFs();
  const calls: string[] = [];
  // The host disk answers as node's modules do, and memfs types each call more loosely.
  const promises: typeof realPromises = Object(recording(host.calls, calls));
  const fs: typeof realFs = Object({ ...recording(host.syncCalls, calls), promises });
  const memory = new MemoryDisk(root);
  return { memory, host, real: fs, calls, disk: memory.promises(promises), sync: memory.sync(fs) };
}
