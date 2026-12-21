import * as nodeFs from 'node:fs';
import { join, sep } from 'node:path';
import { text } from 'node:stream/consumers';
import { finished } from 'node:stream/promises';
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { recordingDisk } from '../../test/recording-disk.ts';
import type { MemoryDisk } from './memory-disk.ts';

const ROOT = join(sep, 'memory-disk');
const OUTSIDE = join(sep, 'outside');
const at = (name: string) => join(ROOT, name);
const outside = (name: string) => join(OUTSIDE, name);

/** The classes of streams with what each takes, which the types of node leave out. */
interface StreamClasses {
  ReadStream: new (path: string, options?: object | string) => nodeFs.ReadStream;
  WriteStream: new (path: string, options?: object) => nodeFs.WriteStream;
}

let sync: typeof nodeFs;
let streams: StreamClasses;
let calls: string[];
let memory: MemoryDisk;
let host: ReturnType<typeof recordingDisk>['host'];
beforeEach(() => {
  ({ sync, calls, memory, host } = recordingDisk(ROOT));
  streams = Object(sync);
  host.mkdir(OUTSIDE);
  host.write(outside('f'), 'outside');
  sync.writeFileSync(at('f'), 'memory');
});

/** Ends a stream with `held`, and waits until it is written. */
const written = async (stream: nodeFs.WriteStream, held: string): Promise<void> =>
  finished(stream.end(held));

/** Ends a stream of text, and waits until it is closed. */
async function closed(stream: nodeFs.Utf8Stream): Promise<void> {
  const done = new Promise((resolve) => {
    stream.once('close', resolve);
  });
  stream.end();
  await done;
}

describe('a stream made with its class', () => {
  it('reads and writes a path in the folder in memory', async () => {
    expect(await text(new streams.ReadStream(at('f')))).toBe('memory');
    await written(new streams.WriteStream(at('new')), 'one');
    expect(sync.readFileSync(at('new'), 'utf8')).toBe('one');
    expect(calls).toEqual([]);
  });

  it('takes its options, and an encoding in their place', async () => {
    expect(await text(new streams.ReadStream(at('f'), { start: 1, end: 3 }))).toBe('emo');
    await written(new streams.WriteStream(at('f'), { flags: 'a' }), '!');
    const [first] = await new streams.ReadStream(at('f'), 'utf8').toArray();
    expect(first).toBe('memory!');
    expect(calls).toEqual([]);
  });

  it('is on the real disk for a path elsewhere', async () => {
    expect(await text(new streams.ReadStream(outside('f')))).toBe('outside');
    await written(new streams.WriteStream(outside('new')), 'one');
    expect(host.text(outside('new'))).toBe('one');
    expect(calls).toEqual(['ReadStream', 'WriteStream']);
  });

  it('is of the class of node, from each disk, by its class or by its call', () => {
    const { ReadStream, WriteStream } = nodeFs;
    for (const where of [at, outside]) {
      for (const read of [new streams.ReadStream(where('f')), sync.createReadStream(where('f'))]) {
        expect(read).toBeInstanceOf(sync.ReadStream);
        expect(read).toBeInstanceOf(ReadStream);
        expect(read).not.toBeInstanceOf(sync.WriteStream);
        read.destroy();
      }
      for (const write of [
        new streams.WriteStream(where('f')),
        sync.createWriteStream(where('f')),
      ]) {
        expect(write).toBeInstanceOf(sync.WriteStream);
        expect(write).toBeInstanceOf(WriteStream);
        write.destroy();
      }
    }
  });

  it('can be of a class made from it, or made with no new', async () => {
    class Named extends streams.ReadStream {
      readonly label = 'named';
    }
    const named = new Named(at('f'));
    expect(named).toBeInstanceOf(Named);
    expect(named.label).toBe('named');
    expect(await text(named)).toBe('memory');
    const plain: nodeFs.ReadStream = Reflect.apply(sync.ReadStream, undefined, [at('f')]);
    expect(await text(plain)).toBe('memory');
  });

  it('goes by its descriptor when it has one', async () => {
    const fd = sync.openSync(at('f'), 'r');
    expect(await text(new streams.ReadStream(outside('f'), { fd }))).toBe('memory');
    expect(await text(sync.createReadStream(at('f'), { fd: sync.openSync(at('f'), 'r') }))).toBe(
      'memory',
    );
    expect(calls).toEqual([]);
    const elsewhere = new streams.ReadStream(at('f'), { fd: 3 });
    elsewhere.on('error', () => {}).destroy();
    expect(calls).toEqual(['ReadStream']);
  });

  it('works with an fs of its own when it comes with one', async () => {
    const own = recordingDisk(ROOT);
    own.sync.writeFileSync(at('f'), 'own');
    expect(await text(new streams.ReadStream(at('f'), { fs: own.sync }))).toBe('own');
  });

  it('throws an error that names a path which memory does not make', () => {
    const beside = join(sep, 'beside');
    const message = `The memory disk makes no name beside its folder ${ROOT}: ${beside}.`;
    for (const make of [
      () => new streams.WriteStream(beside),
      () => new streams.ReadStream(beside, { flags: 'a+' }),
      () => new sync.Utf8Stream({ dest: beside }),
    ]) {
      expect(make).toThrow(message);
    }
    expect(calls).toEqual([]);
  });

  it('is absent when the real module has no such class', () => {
    const { ReadStream: _, ...older } = nodeFs;
    expect(memory.sync(older)).not.toHaveProperty('ReadStream');
  });
});

describe('a stream of text', () => {
  it('writes a path in the folder in memory', async () => {
    const stream = new sync.Utf8Stream({ dest: at('log'), sync: true });
    expect(stream).toBeInstanceOf(nodeFs.Utf8Stream);
    stream.write('one\n');
    await closed(stream);
    expect(sync.readFileSync(at('log'), 'utf8')).toBe('one\n');
    expect(calls).toEqual([]);
  });

  it('goes on to a path of the other disk when it opens one', async () => {
    const stream = new sync.Utf8Stream({ dest: outside('log'), sync: true });
    stream.write('one\n');
    stream.reopen(at('log'));
    stream.write('two\n');
    await closed(stream);
    expect(host.text(outside('log'))).toBe('one\n');
    expect(sync.readFileSync(at('log'), 'utf8')).toBe('two\n');
  });
});
