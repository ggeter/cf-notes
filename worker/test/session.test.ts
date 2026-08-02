import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { signState, unsignState } from '../src/session';

function testEnv(secret = 'test-secret'): Env {
  return { SESSION_SECRET: secret } as Env;
}

describe('state signing', () => {
  it('round-trips a value', async () => {
    const signed = await signState(testEnv(), 'hello');
    await expect(unsignState(testEnv(), signed)).resolves.toBe('hello');
  });

  it('round-trips values containing dots', async () => {
    const signed = await signState(testEnv(), 'a.b.c.d');
    await expect(unsignState(testEnv(), signed)).resolves.toBe('a.b.c.d');
  });

  it('round-trips an empty value', async () => {
    const signed = await signState(testEnv(), '');
    await expect(unsignState(testEnv(), signed)).resolves.toBe('');
  });

  it('rejects a tampered signature', async () => {
    const signed = await signState(testEnv(), 'hello');
    const last = signed.slice(-1);
    const tampered =
      signed.slice(0, -1) + (last === 'A' ? 'B' : 'A');

    await expect(unsignState(testEnv(), tampered)).resolves.toBeNull();
  });

  it('rejects a tampered value', async () => {
    const signed = await signState(testEnv(), 'hello');
    const tampered = `jello${signed.slice('hello'.length)}`;

    await expect(unsignState(testEnv(), tampered)).resolves.toBeNull();
  });

  it('rejects a value signed with a different secret', async () => {
    const signed = await signState(testEnv('secret-one'), 'hello');
    await expect(
      unsignState(testEnv('secret-two'), signed)
    ).resolves.toBeNull();
  });

  it('rejects input without a separator', async () => {
    await expect(unsignState(testEnv(), 'noseparator')).resolves.toBeNull();
  });

  it('rejects a truncated signature', async () => {
    const signed = await signState(testEnv(), 'hello');
    await expect(
      unsignState(testEnv(), signed.slice(0, -5))
    ).resolves.toBeNull();
  });

  it('produces url-safe output', async () => {
    const signed = await signState(testEnv(), 'some-state-value');
    expect(signed).toMatch(/^[A-Za-z0-9._-]+$/);
  });
});
