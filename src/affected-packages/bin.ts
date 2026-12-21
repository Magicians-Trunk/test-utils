#!/usr/bin/env node
/** The command `affected-packages`, run. Only this bin sets the exit code. */
import { argv } from 'node:process';
import { runCommandLine } from '@magicians/command-line/run';
import { affectedPackages } from './affected-packages.ts';

process.exitCode = await runCommandLine(affectedPackages, argv.slice(2));
