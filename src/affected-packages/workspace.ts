/** The pnpm workspace that `affected-packages` runs in: its folder, and the folders of its packages. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXIT } from '@magicians/command-line/exit-codes';
import { UsageError } from '@magicians/command-line/errors';
import { parseAllDocuments } from 'yaml';
import { z } from 'zod';

/** The file that marks the top folder of a pnpm workspace. */
const WORKSPACE_FILE = 'pnpm-workspace.yaml';
/** The file that holds what pnpm installed in the workspace. */
const LOCKFILE = 'pnpm-lock.yaml';
/** The name that the lockfile gives to the top folder itself. */
const TOP = '.';

/** The part of a lockfile that names the packages of the workspace, each by its folder. */
const lockfileSchema = z.object({ importers: z.record(z.string(), z.unknown()).optional() });

/** The nearest folder that holds a pnpm workspace, from `folder` up. */
export function workspaceFrom(folder: string): string {
  let at = folder;
  while (!existsSync(join(at, WORKSPACE_FILE))) {
    if (dirname(at) === at) {
      throw new UsageError(
        `No folder from ${folder} up has a ${WORKSPACE_FILE}. Run the command in a pnpm workspace.`,
        [],
        EXIT.notFound,
      );
    }
    at = dirname(at);
  }
  return at;
}

/**
 * The folders of the packages of the workspace at `workspace`, from its lockfile. So they are the
 * packages that pnpm installed. The top folder is not one of them. pnpm can write more than one
 * YAML document in a lockfile.
 */
export function packageFolders(workspace: string): string[] {
  const lockfile = join(workspace, LOCKFILE);
  if (!existsSync(lockfile)) {
    throw new UsageError(
      `The workspace ${workspace} has no ${LOCKFILE}. Run pnpm install to make it.`,
      [],
      EXIT.notFound,
    );
  }
  return parseAllDocuments(readFileSync(lockfile, 'utf8'))
    .flatMap((document) => {
      const [error] = document.errors;
      if (error !== undefined) {
        throw new Error(`${lockfile} is not a lockfile that pnpm wrote: ${error.message}`);
      }
      return Object.keys(lockfileSchema.parse(document.toJS()).importers ?? {});
    })
    .filter((folder) => folder !== TOP);
}
