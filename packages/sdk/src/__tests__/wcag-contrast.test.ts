import { describe, it, expect } from 'vitest';
import { contrastRatio, contrastScore } from '../wcag-contrast.js';

describe('contrastRatio', () => {
  it('returns exactly 21 for black-on-white', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
  });

  it('returns exactly 21 for white-on-black (order-independent)', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBe(21);
  });

  it('returns exactly 1 for same-color pair (black)', () => {
    expect(contrastRatio('#000000', '#000000')).toBe(1);
  });

  it('returns exactly 1 for same-color pair (white)', () => {
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
  });

  it('is symmetric — order of arguments does not change result', () => {
    const a = '#336699';
    const b = '#ffcc00';
    expect(contrastRatio(a, b)).toBe(contrastRatio(b, a));
  });

  it('returns a value in [1, 21] for arbitrary pairs', () => {
    const pairs: [string, string][] = [
      ['#ff0000', '#0000ff'],
      ['#123456', '#abcdef'],
      ['#804000', '#ffff00'],
    ];
    for (const [a, b] of pairs) {
      const r = contrastRatio(a, b);
      expect(r).toBeGreaterThanOrEqual(1);
      expect(r).toBeLessThanOrEqual(21);
    }
  });
});

describe('contrastScore', () => {
  it("returns 'Fail' for ratios below 4.5", () => {
    expect(contrastScore(1)).toBe('Fail');
    expect(contrastScore(3)).toBe('Fail');
    expect(contrastScore(4.49)).toBe('Fail');
  });

  it("returns 'AA' exactly at the 4.5 boundary", () => {
    expect(contrastScore(4.5)).toBe('AA');
  });

  it("returns 'AA' for ratios in [4.5, 7)", () => {
    expect(contrastScore(5)).toBe('AA');
    expect(contrastScore(6.99)).toBe('AA');
  });

  it("returns 'AAA' exactly at the 7 boundary", () => {
    expect(contrastScore(7)).toBe('AAA');
  });

  it("returns 'AAA' for ratios at/above 7", () => {
    expect(contrastScore(7.1)).toBe('AAA');
    expect(contrastScore(21)).toBe('AAA');
  });

  it("maps #000000 vs #ffffff (ratio=21) to 'AAA'", () => {
    expect(contrastScore(contrastRatio('#000000', '#ffffff'))).toBe('AAA');
  });
});
