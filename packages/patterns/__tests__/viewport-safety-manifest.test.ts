/**
 * viewport-safety-manifest.test.ts — guard + classification assertions for
 * the generated viewport-safety manifest (pgen#3381, epic pgen#3378 Crisp Procedural Crop).
 *
 * Asserts:
 *   1. Every pattern registered in patternRegistry has an entry in the manifest.
 *   2. Known-safe patterns (vector-only, no ImageData) are correctly classified.
 *   3. Known-unsafe patterns (ImageData usage in generate()) are correctly classified.
 *   4. Default-deny: an absent pattern name returns false for both lanes.
 *   5. User-script patterns (not in manifest by convention) return false.
 *   6. GPU patterns have gpuSafe=true.
 *   7. isViewportSafe accessor correctly routes by lane.
 *
 * Test anchors (from spike findings §4 — accepted safe/unsafe witnesses):
 *   safe  = 'interleaved-frequency-chevrons' (zero ImageData calls, proven in spike)
 *   safe  = 'acanthus-scroll' (vector-only pattern, no ImageData)
 *   unsafe= 'agate-band-layers' (uses createImageData / putImageData)
 *   unsafe= 'marble' (uses createImageData / putImageData for noise rendering)
 *
 * Note: the guard for manifest STALENESS lives in scripts/gen.mjs --check
 * (run by b4push). This test file asserts runtime correctness of the committed manifest.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { patternRegistry } from '../src/patterns/index.js';
import {
  VIEWPORT_SAFETY_MANIFEST,
  isViewportSafe,
} from '../src/viewport-safety.js';

// ── 1. Every registered pattern has a manifest entry ─────────────────────────

describe('viewport-safety manifest — completeness (#3381)', () => {
  it('contains an entry for every pattern in patternRegistry (no gaps)', () => {
    const missing = patternRegistry
      .map((p) => p.name)
      .filter((name) => !(name in VIEWPORT_SAFETY_MANIFEST));

    expect(missing, `patterns missing from manifest: ${missing.join(', ')}`).toHaveLength(0);
  });

  it('has only the four intentional registry orphans', () => {
    const registered = new Set(patternRegistry.map((pattern) => pattern.name));
    const orphans = Object.keys(VIEWPORT_SAFETY_MANIFEST)
      .filter((name) => !registered.has(name))
      .sort();
    expect(orphans).toEqual([
      'h-tree-canopy-grid',
      'sunken-panel-grid',
      'tortoise-shell-mosaic',
      'truchet-quarter-turn',
    ]);
  });
});

// ── 2. Known-safe patterns ────────────────────────────────────────────────────

describe('viewport-safety manifest — known-safe patterns (cpuSafe=true)', () => {
  it('classifies interleaved-frequency-chevrons as cpuSafe=true (zero ImageData calls — spike proof)', () => {
    expect(VIEWPORT_SAFETY_MANIFEST['interleaved-frequency-chevrons']).toEqual({
      cpuSafe: true,
      gpuSafe: false,
    });
  });

  it('classifies acanthus-scroll as cpuSafe=true (vector-only pattern)', () => {
    expect(VIEWPORT_SAFETY_MANIFEST['acanthus-scroll']).toEqual({
      cpuSafe: true,
      gpuSafe: false,
    });
  });

  it('isViewportSafe returns true for chevrons / cpu lane', () => {
    expect(isViewportSafe('interleaved-frequency-chevrons', 'cpu')).toBe(true);
  });

  it('isViewportSafe returns true for acanthus-scroll / cpu lane', () => {
    expect(isViewportSafe('acanthus-scroll', 'cpu')).toBe(true);
  });
});

// ── 3. Known-unsafe patterns ──────────────────────────────────────────────────

describe('viewport-safety manifest — known-unsafe patterns (cpuSafe=false)', () => {
  it('classifies agate-band-layers as cpuSafe=false (uses createImageData/putImageData)', () => {
    const entry = VIEWPORT_SAFETY_MANIFEST['agate-band-layers'];
    expect(entry).toBeDefined();
    expect(entry!.cpuSafe).toBe(false);
  });

  it('classifies marble as cpuSafe=false (per-pixel ImageData noise rendering)', () => {
    const entry = VIEWPORT_SAFETY_MANIFEST['marble'];
    expect(entry).toBeDefined();
    expect(entry!.cpuSafe).toBe(false);
  });

  it('isViewportSafe returns false for agate-band-layers / cpu lane', () => {
    expect(isViewportSafe('agate-band-layers', 'cpu')).toBe(false);
  });

  it('isViewportSafe returns false for marble / cpu lane', () => {
    expect(isViewportSafe('marble', 'cpu')).toBe(false);
  });
});

// ── 4. Default-deny (absent pattern) ─────────────────────────────────────────

describe('viewport-safety manifest — default-deny', () => {
  it('returns false for an unknown pattern on cpu lane (user-script pattern)', () => {
    expect(isViewportSafe('user-script-runtime-code', 'cpu')).toBe(false);
  });

  it('returns false for an unknown pattern on gpu lane', () => {
    expect(isViewportSafe('user-script-runtime-code', 'gpu')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isViewportSafe('', 'cpu')).toBe(false);
  });
});

// ── 5. GPU patterns have gpuSafe=true ────────────────────────────────────────

describe('viewport-safety manifest — GPU patterns', () => {
  it('classifies agate-band-drift as gpuSafe=true (declares gpu: property)', () => {
    const entry = VIEWPORT_SAFETY_MANIFEST['agate-band-drift'];
    expect(entry).toBeDefined();
    expect(entry!.gpuSafe).toBe(true);
  });

  it('classifies a known GPU pattern as cpuSafe=false (CPU fallback uses ImageData)', () => {
    // agate-band-drift has a GPU path (gpuSafe) but its CPU fallback uses ImageData
    const entry = VIEWPORT_SAFETY_MANIFEST['agate-band-drift'];
    expect(entry).toBeDefined();
    expect(entry!.cpuSafe).toBe(false);
  });

  it('isViewportSafe returns true for agate-band-drift / gpu lane', () => {
    expect(isViewportSafe('agate-band-drift', 'gpu')).toBe(true);
  });

  it('isViewportSafe returns false for agate-band-drift / cpu lane (unsafe CPU fallback)', () => {
    expect(isViewportSafe('agate-band-drift', 'cpu')).toBe(false);
  });

  it('every pattern in registry with gpu declared has gpuSafe=true in manifest', () => {
    const gpuPatterns = patternRegistry.filter((p) => p.gpu !== undefined);
    const wronglySafe = gpuPatterns.filter((p) => {
      const entry = VIEWPORT_SAFETY_MANIFEST[p.name];
      return entry === undefined || !entry.gpuSafe;
    });
    expect(
      wronglySafe.map((p) => p.name),
      'GPU patterns missing gpuSafe=true in manifest',
    ).toHaveLength(0);
  });
});

// ── 6. Safe/unsafe counts match the spike figures ────────────────────────────

describe('viewport-safety manifest — aggregate counts', () => {
  it('has cpuSafe=false for exactly the patterns whose code calls the ImageData API', () => {
    const calls = /(?:\.(?:get|put|create)ImageData|\bpaperGrain)\(/;
    const sources = new URL('../src/patterns/', import.meta.url);
    const calling = readdirSync(sources)
      .filter((file) => file.endsWith('.ts') && file !== 'index.ts' && calls.test(readFileSync(new URL(file, sources), 'utf8')))
      .map((file) => file.slice(0, -'.ts'.length));
    const unsafe = Object.keys(VIEWPORT_SAFETY_MANIFEST).filter((name) => !VIEWPORT_SAFETY_MANIFEST[name]!.cpuSafe);
    // Has a control with the key `paperGrain`, which the classifier flags to be on the safe side.
    const overFlagged = ['torn-poster-layers'];
    expect(unsafe.sort()).toEqual([...calling, ...overFlagged].sort());
  });

  it('has not lost the cpuUnsafe patterns that the spike measured (622 of 2350)', () => {
    const entries = Object.values(VIEWPORT_SAFETY_MANIFEST);
    const unsafeCount = entries.filter((e) => !e.cpuSafe).length;
    // Drawn patterns never touch ImageData, so the share falls as the collection grows, but the number does not.
    expect(unsafeCount).toBeGreaterThanOrEqual(622);
    expect(unsafeCount / entries.length).toBeLessThan(0.3);
  });

  it('has gpuSafe=true for exactly the patterns with a shader', () => {
    const gpuSafe = Object.keys(VIEWPORT_SAFETY_MANIFEST).filter((name) => VIEWPORT_SAFETY_MANIFEST[name]!.gpuSafe);
    const withShader = patternRegistry.filter((pattern) => pattern.gpu).map((pattern) => pattern.name);
    expect(gpuSafe.sort()).toEqual(withShader.sort());
  });
});
