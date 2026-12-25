/**
 * Behavioural completeness guard for `schemeMode` (epic pgen#4362).
 *
 * ## Why this exists
 *
 * pgen#4364 derived the `schemeMode: 'cyclic'` set by grepping pattern sources for
 * a `// scheme-mode: cyclic` doc comment. That comment is NOT a behavioural
 * classifier — it is free-form prose in some patterns
 * (`rotating-squares.ts` reads `// scheme-mode: per-cell fg squares over bg`),
 * so the grep silently misses patterns that genuinely seed-shuffle.
 *
 * The property pgen#4365's GPU replay actually depends on is behavioural:
 *
 *   a pattern that (a) calls `setupPatternColors` — i.e. seed-shuffles its
 *   foreground palette via `shuffleArray(palette.slice(1), rand)` — and
 *   (b) ships a sibling `.frag` — i.e. also renders on the GPU lane, which
 *   binds `u_palette` in the scheme's DECLARED order
 *
 * ...has a CPU/GPU foreground-order divergence, and needs `schemeMode:
 * 'cyclic'` for `resolveGpuPaletteSlots` to correct it.
 *
 * The three guards pgen#4362 shipped all key off the doc comment, so none of them
 * can see a pattern that shuffles without carrying the tag:
 *   - `scheme-mode-metadata.test.ts` checks field ↔ comment CONSISTENCY; a
 *     pattern with neither agrees with itself and passes.
 *   - `cyclic-gpu-prologue-4365.test.ts` filters to sources that already carry
 *     the tag, so an untagged shuffler is outside its universe.
 *   - `gpu-cyclic-palette-parity-4365.test.ts` samples known-tagged patterns.
 *
 * This test closes that blind spot: it enumerates the divergent set from
 * BEHAVIOUR and requires every member to be either declared `cyclic` or
 * named in the deferred allowlist below. A new GPU-backed shuffler therefore
 * fails here instead of silently rendering different colours on each lane.
 *
 * Pure source-text inspection — nothing is rendered.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PATTERNS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * GPU-backed shufflers that are KNOWN to still diverge and are deliberately
 * out of pgen#4365's scope, tracked by their own issue.
 *
 * pgen#4365 mirrors one specific prologue + pad-to-7 rule (pinned by
 * `cyclic-gpu-prologue-4365.test.ts`). Tagging a pattern `cyclic` without
 * first confirming it shares that recipe would feed the GPU a WRONG
 * permutation — strictly worse than the current, known, uniform divergence.
 * So these are recorded rather than opportunistically tagged.
 *
 * Shrink this list — never grow it. A new entry means a new pattern shipped
 * with a lane divergence.
 *
 * EMPTY as of pgen#4409: all 8 formerly-deferred patterns (`domain-warp`,
 * `marble`, `topographic`, `wave-interference`, `halftone`,
 * `lissajous-weave`, `moire`, `nami`) are now dispositioned — 5 tagged
 * `schemeMode: 'cyclic'` with the plain prologue, 3 tagged `schemeMode:
 * 'cyclic'` + `cyclicReplay: 'noise2d'` (their replay burns the noise
 * table's 255 draws before shuffling — see `cyclic-gpu-palette.ts`).
 */
const DEFERRED_DIVERGENT = new Set<string>([]);

interface PatternSource {
  name: string;
  source: string;
  shuffles: boolean;
  gpuBacked: boolean;
  declaresCyclic: boolean;
}

function listPatternSources(): PatternSource[] {
  const out: PatternSource[] = [];
  for (const entry of readdirSync(PATTERNS_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) continue;
    if (entry.name === 'index.ts') continue;
    const file = path.join(PATTERNS_DIR, entry.name);
    const source = readFileSync(file, 'utf8');
    out.push({
      name: entry.name.replace(/\.ts$/, ''),
      source,
      shuffles: /setupPattern(?:Colors|Render)\(/.test(source),
      gpuBacked: existsSync(file.replace(/\.ts$/, '.frag')),
      declaresCyclic: /schemeMode:\s*'cyclic'/.test(source),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const SOURCES = listPatternSources();
const DIVERGENT = SOURCES.filter((p) => p.shuffles && p.gpuBacked);

describe('#4362 — schemeMode classification is behaviourally complete', () => {
  it('found a non-trivial set of pattern sources to audit', () => {
    // Guards against the vacuous-suite failure mode: a broken walker would
    // make every assertion below pass over an empty set.
    expect(SOURCES.length).toBeGreaterThan(100);
    expect(DIVERGENT.length).toBeGreaterThan(10);
  });

  it('every GPU-backed pattern that seed-shuffles is either declared cyclic or explicitly deferred', () => {
    const unaccounted = DIVERGENT.filter(
      (p) => !p.declaresCyclic && !DEFERRED_DIVERGENT.has(p.name),
    ).map((p) => p.name);

    expect(
      unaccounted,
      `These patterns call setupPatternColors AND ship a .frag, so their CPU and GPU ` +
        `lanes assign different foreground colors — but they are neither declared ` +
        `schemeMode: 'cyclic' nor listed in DEFERRED_DIVERGENT. Either add the field ` +
        `(after confirming the pattern shares the prologue + pad rule that ` +
        `cyclic-gpu-palette.ts mirrors) or add it to the allowlist with an issue ref.`,
    ).toEqual([]);
  });

  it('the deferred allowlist has no stale entries', () => {
    // If a deferred pattern later gets tagged, or stops shuffling, or loses its
    // shader, its allowlist entry must go — otherwise the list rots into a
    // permanent exemption nobody re-checks.
    const stale = [...DEFERRED_DIVERGENT].filter((name) => {
      const p = SOURCES.find((s) => s.name === name);
      return !p || !p.shuffles || !p.gpuBacked || p.declaresCyclic;
    });
    expect(stale, 'Remove these from DEFERRED_DIVERGENT — they no longer diverge.').toEqual([]);
  });

  it('no pattern declares cyclic without actually shuffling', () => {
    // The reverse error: a `cyclic` tag on a pattern that never shuffles would
    // make resolveGpuPaletteSlots apply a permutation the CPU never applied.
    const bogus = SOURCES.filter((p) => p.declaresCyclic && !p.shuffles).map((p) => p.name);
    expect(bogus).toEqual([]);
  });
});
