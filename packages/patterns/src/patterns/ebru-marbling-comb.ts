import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lerpColor, lighten } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'dropCount', label: 'Ink Drops', type: 'slider', min: 30, max: 200, step: 1, defaultValue: 80 },
  // Each drop shoves its predecessors outward, so a good deal of ink is carried
  // off the edges — the floor keeps the bath from reading as bare.
  { key: 'inkCoverage', label: 'Ink Coverage', type: 'slider', min: 1.8, max: 5, step: 0.1, defaultValue: 3 },
  { key: 'dropVariation', label: 'Drop Size Spread', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  {
    key: 'combStyle',
    label: 'Comb Figure',
    type: 'select',
    options: [
      { value: 0, label: 'Gel-git' },
      { value: 1, label: 'Nonpareil' },
      { value: 2, label: 'Peacock' },
      { value: 3, label: 'Bouquet' },
    ],
    defaultValue: 1,
  },
  { key: 'combPasses', label: 'Comb Passes', type: 'slider', min: 1, max: 8, step: 1, defaultValue: 3 },
  { key: 'tineDivisions', label: 'Tine Count', type: 'slider', min: 6, max: 60, step: 1, defaultValue: 22 },
  // Tine influence radius as a fraction of that comb's OWN tine spacing. Must
  // stay well under 1: once a tine's pull reaches its neighbour, an alternating
  // family cancels itself out and the comb washes back into blobs.
  { key: 'tineSharpness', label: 'Tine Sharpness', type: 'slider', min: 0.1, max: 0.6, step: 0.02, defaultValue: 0.28 },
  { key: 'strokeAmplitude', label: 'Stroke Amplitude', type: 'slider', min: 0.3, max: 2, step: 0.05, defaultValue: 1 },
  { key: 'waveAmplitude', label: 'Comb Waviness', type: 'slider', min: 0, max: 1.5, step: 0.05, defaultValue: 0.6 },
  { key: 'waveFrequency', label: 'Wave Frequency', type: 'slider', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  granularityParam(),
];

/** Workload caps — see the sub-issue's mandatory bounds. */
const MAX_DROPS = 200;
const MAX_COMB_PASSES = 8;
const MAX_POINTS_PER_DROP = 720;

/** Global boundary-point budget. Combing stretches arcs, and resampling to keep
 * them smooth grows the point count; past this the resample is skipped rather
 * than allowed to run away. */
const MAX_TOTAL_POINTS = 90000;

/** Ceiling on the pieces a single over-long segment may split into. */
const MAX_SPLIT = 64;

/** Fixed-size rand() pool for the tine schedule. Drawn whole regardless of the
 * selected figure, so changing `combStyle` cannot shift the PRNG stream. */
const SCHEDULE_POOL = 16;

/** Value-ladder rungs synthesised per hue when the palette is too thin to give
 * each nested ink drop its own distinct colour. */
const VALUE_RUNGS = 6;

/**
 * The ink palette: one distinct tone per nested drop layer. Marbling's whole
 * legibility is that a drop reads as separate from the ring it displaced, so a
 * thin palette (the 2-colour render sweep hands over a SINGLE foreground colour)
 * would otherwise collapse every ring into one indistinguishable mass — landing
 * this pattern on top of the noise fake it is meant to be distinct from. When
 * hues run out we fan each one into a dark→light value ladder so the depth order
 * still reads by brightness.
 */
function buildInkTones(fgColors: string[]): string[] {
  if (fgColors.length >= 3) return fgColors;
  const tones: string[] = [];
  for (const c of fgColors) {
    for (let k = 0; k < VALUE_RUNGS; k++) {
      tones.push(lerpColor(darken(c, 0.4), lighten(c, 0.55), k / (VALUE_RUNGS - 1)));
    }
  }
  return tones;
}

interface InkPath {
  pts: number[];
  color: string;
}

interface TineFamily {
  /** unit normal of the tine lines */
  nx: number;
  ny: number;
  /** travel direction — parallel to the lines the tines trace */
  ux: number;
  uy: number;
  o0: number;
  spacing: number;
  count: number;
  amps: Float64Array;
  lambda: number;
  waveAmp: number;
  waveFreq: number;
  wavePhase: number;
  /** how many neighbouring tines to sum before the exponential tail is nil */
  window: number;
}

/**
 * The Lu–Jaffer–Ebert drop map: transport every existing boundary point to make
 * room for a new circle of radius `r` at `c`, in closed form.
 *
 *   p' = c + (p - c) * sqrt(1 + r^2 / |p - c|^2)
 *
 * A point at distance d lands at sqrt(d^2 + r^2), so the disc of radius d maps
 * onto the annulus between r and sqrt(d^2 + r^2) — the same area, exactly. That
 * exactness is why the rings nest perfectly instead of approximately, and it is
 * what makes this marbling rather than a picture of marbling.
 */
function applyDrop(pts: number[], cx: number, cy: number, r2: number): void {
  for (let i = 0; i < pts.length; i += 2) {
    const dx = pts[i] - cx;
    const dy = pts[i + 1] - cy;
    const d2 = dx * dx + dy * dy;
    const f = Math.sqrt(1 + r2 / Math.max(d2, 1e-6));
    pts[i] = cx + dx * f;
    pts[i + 1] = cy + dy * f;
  }
}

/**
 * The tine operator: a family of parallel tines dragged along their own lines,
 * each displacing the fluid by `a * lambda^distance` from its path. `lambda` in
 * (0,1) makes the influence decay exponentially with distance from the tine, so
 * a single stroke shears every ink boundary it passes coherently — hairpins,
 * not smears. Alternating the sign of `a` down the family gives gel-git and
 * nonpareil; letting the offset wander sinusoidally along the line gives the
 * wavy combs.
 */
function applyTineFamily(pts: number[], f: TineFamily): void {
  const tx = -f.ny;
  const ty = f.nx;
  for (let i = 0; i < pts.length; i += 2) {
    const px = pts[i];
    const py = pts[i + 1];
    const s = px * f.nx + py * f.ny;
    const woff =
      f.waveAmp === 0 ? 0 : f.waveAmp * Math.sin(f.waveFreq * (px * tx + py * ty) + f.wavePhase);

    let disp = 0;
    const j0 = Math.round((s - woff - f.o0) / f.spacing);
    const lo = Math.max(0, j0 - f.window);
    const hi = Math.min(f.count - 1, j0 + f.window);
    for (let j = lo; j <= hi; j++) {
      const o = f.o0 + j * f.spacing + woff;
      disp += f.amps[j] * Math.pow(f.lambda, Math.abs(s - o));
    }

    pts[i] = px + f.ux * disp;
    pts[i + 1] = py + f.uy * disp;
  }
}

/**
 * A fresh copy of a tine family for a repeat pass: same geometry, its tines
 * offset by `shift` spacings so they fall between the previous pass's, and
 * amplitude scaled by `ampScale` so successive passes feather progressively
 * finer. Marbling's closed-form transport keeps every ink edge hard no matter
 * how many passes run, so extra passes add intricacy, never blur — which is what
 * lets the combPasses control stay live across its whole advertised range.
 */
function repeatFamily(f: TineFamily, ampScale: number, shift: number): TineFamily {
  const amps = new Float64Array(f.amps.length);
  for (let j = 0; j < amps.length; j++) amps[j] = f.amps[j] * ampScale;
  return { ...f, amps, o0: f.o0 + shift * f.spacing };
}

/** Split any segment longer than `maxLen` so stretched arcs stay smooth. */
function resample(pts: number[], maxLen: number): number[] {
  const n = pts.length >> 1;
  if (n < 2) return pts;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const x0 = pts[i * 2];
    const y0 = pts[i * 2 + 1];
    const j = i + 1 === n ? 0 : i + 1;
    const dx = pts[j * 2] - x0;
    const dy = pts[j * 2 + 1] - y0;
    out.push(x0, y0);
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len > maxLen) {
      const k = Math.min(MAX_SPLIT, Math.ceil(len / maxLen));
      for (let m = 1; m < k; m++) out.push(x0 + (dx * m) / k, y0 + (dy * m) / k);
    }
  }
  return out;
}

/**
 * Ebru Marbling Comb — Turkish ebru / suminagashi marbling done as marbling:
 * the state is an ordered stack of closed ink boundaries, not a scalar field.
 * Each drop shoves its predecessors outward by the exact area-preserving circle
 * map, so the rings nest perfectly; rakes and combs then shear those rings into
 * gel-git, nonpareil, peacock and bouquet figures by closed-form tine
 * displacement. Filling oldest-first is what turns overlapping discs into
 * nested rings with a real depth order.
 */
// scheme-mode: semantic — size bath from bg; each ink drop from the fg pool
export const ebruMarblingComb: PatternGenerator = {
  name: 'ebru-marbling-comb',
  displayName: 'Ebru Marbling Comb',
  description:
    'Turkish paper marbling: floating ink drops shove each other into exactly nested rings, then a rake and comb feather them into crisp interlocking hairpins',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { fgColors } = setupPatternRender(ctx, options);

    const dropCount = getParam(options, paramDefs, 'dropCount');
    const inkCoverage = getParam(options, paramDefs, 'inkCoverage');
    const dropVariation = getParam(options, paramDefs, 'dropVariation');
    const combStyle = Math.round(getParam(options, paramDefs, 'combStyle'));
    const combPasses = Math.min(MAX_COMB_PASSES, Math.round(getParam(options, paramDefs, 'combPasses')));
    const tineDivisions = getParam(options, paramDefs, 'tineDivisions');
    const tineSharpness = getParam(options, paramDefs, 'tineSharpness');
    const strokeAmplitude = getParam(options, paramDefs, 'strokeAmplitude');
    const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
    const waveFrequency = getParam(options, paramDefs, 'waveFrequency');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);

    // Granularity drives the marbling's scale. Drop COUNT scales with g^2 while
    // the radius is derived from the coverage target, so a finer setting means
    // more and smaller drops at the same ink coverage rather than a bare bath.
    const nDrops = Math.max(8, Math.min(MAX_DROPS, Math.round(dropCount * granularity * granularity)));
    const rBase = Math.sqrt((inkCoverage * width * height) / (nDrops * Math.PI));
    const resampleLen = Math.max(1.5, minDim / 150);

    // ── Draw every seeded value up front ────────────────────────────────────
    // The drop pool is always MAX_DROPS long so the dropCount slider adds and
    // removes drops instead of re-marbling the whole sheet, and the schedule
    // pool is fixed-size so combStyle cannot shift the stream either.
    const dropPool: { u: number; v: number; s: number; c: number }[] = [];
    for (let i = 0; i < MAX_DROPS; i++) {
      dropPool.push({ u: rand(), v: rand(), s: rand(), c: rand() });
    }
    const pool: number[] = [];
    for (let i = 0; i < SCHEDULE_POOL; i++) pool.push(rand());

    // ── Drop the ink ────────────────────────────────────────────────────────
    const inkTones = buildInkTones(fgColors);
    const paths: InkPath[] = [];
    let prevTone = -1;
    for (let i = 0; i < nDrops; i++) {
      const d = dropPool[i];
      // Centres reach a little past the frame so the sheet inks to its edges.
      const cx = (-0.08 + d.u * 1.16) * width;
      const cy = (-0.08 + d.v * 1.16) * height;
      const r = rBase * (1 - dropVariation * 0.6 + dropVariation * 1.2 * d.s);

      for (let k = 0; k < paths.length; k++) applyDrop(paths[k].pts, cx, cy, r * r);

      const m = Math.max(24, Math.min(MAX_POINTS_PER_DROP, Math.round((2 * Math.PI * r) / resampleLen)));
      const pts: number[] = [];
      for (let k = 0; k < m; k++) {
        const th = (k / m) * Math.PI * 2;
        pts.push(cx + Math.cos(th) * r, cy + Math.sin(th) * r);
      }

      // Step to a DIFFERENT tone each drop, or the ring it just displaced
      // vanishes into it. The +1 offset guarantees prevTone is never repeated.
      // The draw (d.c) is unconditional; only the mapping branches.
      const span = Math.max(1, inkTones.length - 1);
      const pick = Math.min(span - 1, Math.floor(d.c * span));
      const idx = inkTones.length > 1 ? (prevTone + 1 + pick) % inkTones.length : 0;
      prevTone = idx;
      paths.push({ pts, color: inkTones[idx] });
    }

    // ── Build the tine schedule ─────────────────────────────────────────────
    const spacing = Math.max(2, minDim / tineDivisions / granularity);

    /**
     * @param spacingFactor famSpacing as a multiple of the base tine spacing
     * @param ampFactor     stroke length as a multiple of THIS family's spacing
     * @param waveFactor    wave offset as a multiple of THIS family's spacing
     * @param oShift        offset of tine 0, as a fraction of famSpacing, so a
     *                      repeated pass lands between the previous pass's tines
     */
    const makeFamily = (
      angle: number,
      spacingFactor: number,
      ampFactor: number,
      alternate: boolean,
      waveFactor: number,
      wavePhase: number,
      oShift = 0,
    ): TineFamily => {
      const famSpacing = spacing * spacingFactor;
      const amp = famSpacing * ampFactor * strokeAmplitude;
      const waveAmp = famSpacing * waveFactor * waveAmplitude;
      // Scaled to THIS family's spacing, so a broad rake gets a broad pull and a
      // fine comb a fine one, and neither ever cancels against its own neighbour.
      // lambda^d == exp(-d / decayLen).
      const decayLen = Math.max(0.8, famSpacing * tineSharpness);
      const lambda = Math.exp(-1 / decayLen);

      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const nx = -uy;
      const ny = ux;

      let oMin = Infinity;
      let oMax = -Infinity;
      const corners = [
        [0, 0],
        [width, 0],
        [0, height],
        [width, height],
      ];
      for (let c = 0; c < corners.length; c++) {
        const o = corners[c][0] * nx + corners[c][1] * ny;
        if (o < oMin) oMin = o;
        if (o > oMax) oMax = o;
      }
      const margin = famSpacing + waveAmp;
      const o0 = oMin - margin + oShift * famSpacing;
      const count = Math.max(2, Math.ceil((oMax - oMin + margin * 2) / famSpacing) + 1);

      const amps = new Float64Array(count);
      for (let j = 0; j < count; j++) amps[j] = alternate && j % 2 === 1 ? -amp : amp;

      return {
        nx,
        ny,
        ux,
        uy,
        o0,
        spacing: famSpacing,
        count,
        amps,
        lambda,
        waveAmp,
        waveFreq: (waveFrequency * Math.PI * 2) / minDim,
        wavePhase,
        // Beyond ~6 decay lengths the exponential tail is under 0.3% of the
        // amplitude — sub-pixel — so the sum is truncated there.
        window: Math.max(1, Math.min(12, Math.ceil((6 * decayLen) / famSpacing))),
      };
    };

    const baseAngle = pool[0] * Math.PI * 2;
    const cross = baseAngle + Math.PI / 2 + (pool[1] - 0.5) * 0.5;

    // Every figure opens with a broad gel-git rake and then works finer, which is
    // the order a marbler actually works in — the fine comb has to have something
    // already drawn out to feather.
    const schedule: TineFamily[] = [];
    if (combStyle === 0) {
      // Gel-git: a broad rake walked down the bath and back, alternate tines
      // pulling opposite ways, the return pass landing between the first's.
      schedule.push(makeFamily(baseAngle, 3, 0.9, true, 0, 0));
      schedule.push(makeFamily(baseAngle, 3, 0.6, true, 0, 0, 0.5));
    } else if (combStyle === 1) {
      // Nonpareil: the classic order — gel-git first, then a fine comb drawn
      // once across it.
      schedule.push(makeFamily(baseAngle, 3, 0.9, true, 0, 0));
      schedule.push(makeFamily(cross, 1, 0.8, false, 0, 0));
      schedule.push(makeFamily(cross, 1, 0.4, true, 0, 0, 0.5));
    } else if (combStyle === 2) {
      // Peacock: nonpareil, then a wavy comb back through it.
      schedule.push(makeFamily(baseAngle, 3, 0.9, true, 0, 0));
      schedule.push(makeFamily(cross, 1, 0.8, false, 0, 0));
      schedule.push(makeFamily(baseAngle, 1.6, 0.7, true, 0.5, pool[2] * Math.PI * 2));
      schedule.push(makeFamily(cross, 1.6, 0.5, true, 0.5, pool[3] * Math.PI * 2, 0.5));
    } else {
      // Bouquet: two crossed wavy families over a broad rake.
      schedule.push(makeFamily(baseAngle, 3, 0.8, true, 0, 0));
      schedule.push(makeFamily(cross, 1.8, 0.7, true, 0.4, pool[4] * Math.PI * 2));
      schedule.push(makeFamily(baseAngle + Math.PI / 4, 1.8, 0.6, true, 0.4, pool[5] * Math.PI * 2));
    }

    // ── Comb ────────────────────────────────────────────────────────────────
    // combPasses runs its full 1..8 range even though a figure's base schedule
    // is only 2..4 families: once the base is spent, its comb (non-rake)
    // families are re-run at shifted offsets and tapering amplitude, so dragging
    // the control always changes the result and higher values feather finer.
    const combFamilies = schedule.length > 1 ? schedule.slice(1) : schedule;
    const passSchedule: TineFamily[] = [];
    for (let s = 0; s < combPasses; s++) {
      if (s < schedule.length) {
        passSchedule.push(schedule[s]);
      } else {
        const rep = s - schedule.length;
        const base = combFamilies[rep % combFamilies.length];
        passSchedule.push(repeatFamily(base, Math.pow(0.82, rep + 1), 0.5 + 0.37 * rep));
      }
    }
    for (const fam of passSchedule) {
      let total = 0;
      for (let k = 0; k < paths.length; k++) {
        applyTineFamily(paths[k].pts, fam);
        total += paths[k].pts.length >> 1;
      }
      if (total < MAX_TOTAL_POINTS) {
        for (let k = 0; k < paths.length; k++) paths[k].pts = resample(paths[k].pts, resampleLen);
      }
    }

    // ── Fill back-to-front, oldest first ────────────────────────────────────
    // Only each drop's OUTER boundary is tracked, so painting the oldest disc
    // first and letting every later one cover its middle is what leaves the
    // older ink reading as a ring. The order is the nesting.
    for (let k = 0; k < paths.length; k++) {
      const pts = paths[k].pts;
      if (pts.length < 6) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.closePath();
      ctx.fillStyle = paths[k].color;
      ctx.fill();
    }
  },
};
