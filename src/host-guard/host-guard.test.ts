import { describe, expect, it } from 'vite-plus/test';
import { hostGuarded, standIn } from '@magicians/command-line/host-guard';
import { guardHost } from './host-guard.ts';

describe('guardHost()', () => {
  it('turns on the host guard, whose stand-ins tell what they left alone', () => {
    const told: string[] = [];
    expect(hostGuarded()).toBe(false);
    guardHost((message) => told.push(message));
    expect(hostGuarded()).toBe(true);
    expect(standIn('security', ['add-trusted-cert', 'ca.pem'])).toBe('');
    expect(told).toEqual(["Left this host's trust store alone: security add-trusted-cert ca.pem"]);
  });
});
