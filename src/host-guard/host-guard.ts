/**
 * The host guard for tests. A test file turns it on at its top, so the code under test reaches
 * none of the host's trust (see `@magicians/command-line/host-guard`, which holds the guard and
 * its stand-ins).
 *
 * @module host-guard
 */
import { guardHost as guardRun } from '@magicians/command-line/host-guard';

/** Turns the host guard on for this test file for good. `told` hears each action stubbed. */
export function guardHost(told: (message: string) => void): void {
  guardRun(told);
}
