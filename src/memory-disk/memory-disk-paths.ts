/**
 * The paths that `MemoryDisk` reads from a call's arguments, in each form that node takes, and
 * where each is from its folder.
 */
import { Buffer } from 'node:buffer';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isUint8Array } from 'node:util/types';

/**
 * The text of a path given as text, as bytes or as a file URL. It is nothing for a value that is no
 * path, which node itself then refuses.
 */
export function textOf(given: unknown): string | undefined {
  if (typeof given === 'string') {
    return given;
  }
  if (isUint8Array(given)) {
    return Buffer.from(given).toString();
  }
  // A test's environment can have a URL class of its own, so this goes by what a URL holds.
  if (Reflect.get(Object(given), 'protocol') !== 'file:') {
    return undefined;
  }
  try {
    return fileURLToPath(String(given));
  } catch {
    return undefined;
  }
}

/** The one absolute, plain path that a given path means, or nothing for a value that is no path. */
export function pathOf(given: unknown): string | undefined {
  const text = textOf(given);
  return text ? resolve(text) : undefined;
}

/** Whether a path is a folder's own, or that of anything under it. */
export const isIn = (folder: string, path: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

/** Whether a path is a name in a folder above `root`, and neither one on the way to it nor in it. */
export const isBeside = (root: string, path: string): boolean =>
  isIn(dirname(path), root) && !isIn(path, root) && !isIn(root, path);
