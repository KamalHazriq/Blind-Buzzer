import { describe, expect, it } from 'vitest';
import { fmtSigned, revealTier, scoreAttempt } from '../src/core/score';
import { hashString, makeRoomCode, mulberry32, normaliseCode } from '../src/core/rng';

describe('scoreAttempt', () => {
  it('scores a late stop', () => {
    const r = scoreAttempt(7, 7.12);
    expect(r.signedError).toBeCloseTo(0.12);
    expect(r.absError).toBeCloseTo(0.12);
    expect(r.isPerfect).toBe(false);
  });
  it('scores an early stop', () => {
    const r = scoreAttempt(5, 4.92);
    expect(r.signedError).toBeCloseTo(-0.08);
    expect(r.absError).toBeCloseTo(0.08);
  });
  it('perfect is under 10 ms', () => {
    expect(scoreAttempt(3, 3.009).isPerfect).toBe(true);
    expect(scoreAttempt(3, 2.991).isPerfect).toBe(true);
    expect(scoreAttempt(3, 3.011).isPerfect).toBe(false);
  });
  it('handles bad input', () => {
    expect(scoreAttempt(3, NaN).elapsed).toBe(0);
    expect(scoreAttempt(3, -1).elapsed).toBe(0);
  });
  it('formats signed errors', () => {
    expect(fmtSigned(0.123)).toBe('+0.12');
    expect(fmtSigned(-0.08)).toBe('-0.08');
    expect(fmtSigned(0.004)).toBe('0.00');
  });
  it('tiers', () => {
    expect(revealTier(0.005)).toBe('perfect');
    expect(revealTier(0.04)).toBe('great');
    expect(revealTier(0.1)).toBe('good');
    expect(revealTier(0.3)).toBe('ok');
    expect(revealTier(0.5)).toBe('miss');
    expect(revealTier(0.01, true)).toBe('miss');
  });
});

describe('rng', () => {
  it('mulberry32 is deterministic', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
  it('hashString is stable', () => {
    expect(hashString('2026-12-06')).toBe(hashString('2026-12-06'));
    expect(hashString('2026-12-06')).not.toBe(hashString('2026-12-07'));
  });
  it('room codes avoid confusing characters', () => {
    for (let i = 0; i < 200; i++) {
      const c = makeRoomCode();
      expect(c).toMatch(/^[A-Z2-9]{5}$/);
      expect(c).not.toMatch(/[IO01S5]/);
    }
    expect(normaliseCode(' ab-c d9x ')).toBe('ABCD9');
  });
});
