import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, hexToRgb, lerpColor, lighten } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'stoneCount', label: 'Stone Islands', type: 'slider', min: 3, max: 7, step: 1, defaultValue: 5 },
  { key: 'rakeDivisions', label: 'Furrow Count', type: 'slider', min: 24, max: 110, step: 1, defaultValue: 48 },
  { key: 'ringZoneWidth', label: 'Ring Band Width', type: 'slider', min: 0.3, max: 2, step: 0.1, defaultValue: 1 },
  { key: 'rakeAngle', label: 'Rake Angle', type: 'slider', min: 0, max: 180, step: 1, defaultValue: 90 },
  { key: 'stoneSize', label: 'Stone Size', type: 'slider', min: 0.045, max: 0.11, step: 0.005, defaultValue: 0.065 },
  { key: 'outlineWobble', label: 'Stone Irregularity', type: 'slider', min: 0, max: 0.3, step: 0.01, defaultValue: 0.13 },
  { key: 'ridgeDepth', label: 'Furrow Depth', type: 'slider', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { key: 'lightAngle', label: 'Sun Angle', type: 'slider', min: 0, max: 360, step: 5, defaultValue: 315 },
  { key: 'sandGrain', label: 'Sand Grain', type: 'slider', min: 0, max: 0.3, step: 0.01, defaultValue: 0.1 },
  { key: 'mossWidth', label: 'Moss Skirt', type: 'slider', min: 0, max: 0.4, step: 0.02, defaultValue: 0.18 },
  { key: 'filletWidth', label: 'Wake Fillet', type: 'slider', min: 0.05, max: 0.8, step: 0.05, defaultValue: 0.35, advanced: true },
  granularityParam(),
];

/** Upper bound on stone islands — the rand() draw pool is sized to this so the
 * stoneCount slider never reshuffles the islands it is not adding/removing. */
const MAX_STONES = 7;

/** Angular harmonics per stone outline (spec: 2–3 sine harmonics with rand phases). */
const OUTLINE_HARMONICS = 3;

/** Furrow pitch floor, in pixels. Keeps the OPEN bed clear of the fade below
 * (|grad F| == 1 there, so 4px sits at 0.25 cycles/px, under the knee); the
 * pinched band edges still fade, which is what they should do. Only binds on
 * small canvases — at 1200px the pitch clears it across the whole slider. */
const MIN_PITCH_PX = 4;

/** Granularity is compressed before it divides the pitch. The raw 0.2–5 range
 * would drive the furrows under the pixel grid at the fine end and flatten the
 * bed to a grey sheen; ^0.75 keeps the slider live across almost all of its
 * travel without ever reaching that. */
const GRANULARITY_EXPONENT = 0.75;

/** A stone is always many furrows across in a real garden — never comparable to
 * the rake pitch. Floors the radius so the ring band still reads at fine pitch. */
const MIN_STONE_PITCHES = 3.5;

/** Cycles/px at which the furrow texture starts and finishes fading out. Past
 * ~0.5 the sampling is at Nyquist and the ridges alias into moire; fading them
 * to their mean tone instead is what the pixel actually averages to. */
const AA_FADE_START = 0.34;
const AA_FADE_END = 0.5;

interface Harmonic {
  k: number;
  amp: number;
  phase: number;
}

interface Stone {
  cx: number;
  cy: number;
  r: number;
  harmonics: Harmonic[];
  /** max over theta of the outline radius — drives the per-pixel reject test */
  rmax: number;
  /** ramp value at the stone centre; phase-locks the rings to the furrow that
   * would have run through the stone had it not been there */
  rampPhase: number;
  /** how far the raked ring band reaches out from the outline */
  zone: number;
  /** centre-distance beyond which this stone provably cannot affect a pixel */
  reach: number;
}

function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/** Outline radius of a stone at angle `theta`. */
function outlineRadius(s: Stone, theta: number): number {
  let r = s.r;
  for (let i = 0; i < s.harmonics.length; i++) {
    const h = s.harmonics[i];
    r += s.r * h.amp * Math.sin(h.k * theta + h.phase);
  }
  return r;
}

/** Signed distance from `(px,py)` to a stone's modulated outline. */
function stoneDistance(s: Stone, px: number, py: number): number {
  const dx = px - s.cx;
  const dy = py - s.cy;
  return Math.sqrt(dx * dx + dy * dy) - outlineRadius(s, Math.atan2(dy, dx));
}

/**
 * Integer hash → [0,1). Used for the per-pixel sand grain: it must be a pure
 * function of (x, y) rather than a rand() draw, because the pixel loop runs
 * after all seeded draws and must not touch the PRNG stream.
 */
function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + seed) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177) | 0;
  h = (h ^ (h >>> 16)) | 0;
  return (h >>> 0) / 4294967296;
}

function traceStone(
  ctx: CanvasRenderingContext2D,
  s: Stone,
  scale: number,
  offX: number,
  offY: number,
): void {
  const steps = 96;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    const r = outlineRadius(s, theta) * scale;
    const px = s.cx + offX + Math.cos(theta) * r;
    const py = s.cy + offY + Math.sin(theta) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * Karesansui Raked Gravel — a zen dry-landscape garden seen from directly
 * above. A rake ramp supplies straight parallel furrows; each stone island
 * contributes a distance field whose isolines are closed rings following its
 * irregular outline. The two are blended over a bounded zone around each stone,
 * so the furrows bend and pinch into concentric rings at the island and
 * straighten out again beyond it. Stones are combined with a polynomial
 * smooth-min, so two islands standing close share one filleted ring zone rather
 * than colliding along a crease.
 */
// scheme-mode: semantic — gravel bed tinted from bg + fg pool; stones/moss from fg pool
export const karesansuiRakeGravel: PatternGenerator = {
  name: 'karesansui-rake-gravel',
  displayName: 'Karesansui Raked Gravel',
  description:
    'A zen dry garden from above: gravel combed into straight furrows that pinch into concentric rings around each moss-skirted stone, then run straight again',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const stoneCount = Math.round(getParam(options, paramDefs, 'stoneCount'));
    const rakeDivisions = getParam(options, paramDefs, 'rakeDivisions');
    const ringZoneWidth = getParam(options, paramDefs, 'ringZoneWidth');
    const rakeAngle = getParam(options, paramDefs, 'rakeAngle');
    const stoneSize = getParam(options, paramDefs, 'stoneSize');
    const outlineWobble = getParam(options, paramDefs, 'outlineWobble');
    const ridgeDepth = getParam(options, paramDefs, 'ridgeDepth');
    const lightAngle = getParam(options, paramDefs, 'lightAngle');
    const sandGrain = getParam(options, paramDefs, 'sandGrain');
    const mossWidth = getParam(options, paramDefs, 'mossWidth');
    const filletWidth = getParam(options, paramDefs, 'filletWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    // Granularity drives the gravel's fineness — the furrow pitch — and nothing
    // else. The stones are objects, not texture: a garden raked finer has more
    // furrows around the SAME boulders, so scaling them here would just zoom the
    // whole image and lose the pattern.
    const pitch = Math.max(
      MIN_PITCH_PX,
      minDim / rakeDivisions / Math.pow(granularity, GRANULARITY_EXPONENT),
    );

    // Rake ramp direction: furrows are the isolines of p·u, i.e. lines
    // perpendicular to u.
    const ra = (rakeAngle * Math.PI) / 180;
    const ux = Math.cos(ra);
    const uy = Math.sin(ra);

    const grainSeed = Math.floor(rand() * 0x7fffffff);

    // Draw the full island pool every time and slice to stoneCount, so moving
    // the slider adds/removes islands instead of reshuffling all of them.
    const stonePool: Stone[] = [];
    for (let i = 0; i < MAX_STONES; i++) {
      const cx = (0.12 + rand() * 0.76) * width;
      const cy = (0.12 + rand() * 0.76) * height;
      const r = Math.max(pitch * MIN_STONE_PITCHES, minDim * stoneSize * (0.6 + rand() * 0.8));
      const harmonics: Harmonic[] = [];
      let ampSum = 0;
      for (let h = 0; h < OUTLINE_HARMONICS; h++) {
        const amp = outlineWobble * (0.35 + rand() * 0.65) * (h === 0 ? 1 : 0.6);
        harmonics.push({ k: h + 2, amp, phase: rand() * Math.PI * 2 });
        ampSum += Math.abs(amp);
      }
      const rmax = r * (1 + ampSum);
      // The band scales with the stone, as it does in a real garden — a bigger
      // boulder carries a wider ring of raked gravel. How many furrows fit in it
      // then falls out of the pitch instead of being dictated.
      const zone = r * ringZoneWidth;
      stonePool.push({
        cx,
        cy,
        r,
        harmonics,
        rmax,
        rampPhase: cx * ux + cy * uy,
        zone,
        // Past q = 1 + 2*fillet a stone cannot pull the blended q back under 1,
        // so it cannot affect the pixel — see the smooth-min below.
        reach: rmax + zone * (1 + 2 * filletWidth),
      });
    }
    const stones = stonePool.slice(0, stoneCount);

    // ── Pass 1: the scalar field ────────────────────────────────────────────
    // Stored whole so pass 2 can finite-difference it for the low-sun lighting
    // without re-evaluating the field at neighbouring pixels.
    const field = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const ramp = x * ux + y * uy;

        // Chained polynomial smooth-min across every island in reach, run on the
        // distance NORMALISED by each stone's own band (q = 0 at the outline, 1
        // at the band edge) so stones of different size share one comparison.
        //
        // The smin carries the winning stone's identity along with it: `dist`
        // and `phase` are lerped by the same blend factor the min dips by. Both
        // must track the SAME stone — mixing the nearest stone's distance with
        // another's phase tears a hard arc across the bed.
        let q = 0;
        let dist = 0;
        let phase = 0;
        let hit = false;
        for (let i = 0; i < stones.length; i++) {
          const s = stones[i];
          const dx = x - s.cx;
          const dy = y - s.cy;
          if (dx * dx + dy * dy > s.reach * s.reach) continue;
          const d = stoneDistance(s, x, y);
          const qi = d / s.zone;
          if (!hit) {
            q = qi;
            dist = d;
            phase = s.rampPhase;
            hit = true;
            continue;
          }
          const h = Math.max(filletWidth - Math.abs(q - qi), 0) / filletWidth;
          const m = h * h * 0.5;
          const dip = m * filletWidth * 0.5;
          if (qi < q) {
            dist = d + (dist - d) * m;
            phase = s.rampPhase + (phase - s.rampPhase) * m;
            q = qi - dip;
          } else {
            dist = dist + (d - dist) * m;
            phase = phase + (s.rampPhase - phase) * m;
            q = q - dip;
          }
        }

        // Blend ramp → rings across the band. An unbounded min(ramp, d) would let
        // each island win forever downstream — both grow at unit rate along the
        // downstream axis — turning the whole bed into stone-centred arcs.
        // Bounding the band is what lets the furrows resume beyond it.
        field[y * width + x] = hit
          ? ramp + (dist + phase - ramp) * smoothstep01(1 - q)
          : ramp;
      }
    }

    // ── Pass 2: shade the gravel ────────────────────────────────────────────
    const sand = lerpColor(bg, fgColors[0], 0.22);
    const [lr, lg, lb] = hexToRgb(darken(sand, 0.32));
    const [hr, hg, hb] = hexToRgb(lighten(sand, 0.32));

    const la = (lightAngle * Math.PI) / 180;
    const lx = Math.cos(la);
    const ly = Math.sin(la);

    // Ridge height in pixels — a shallow relief, so the finite-difference
    // gradient of the field reads as raked sand rather than corrugated metal.
    const ridgeHeight = pitch * 0.12 * ridgeDepth;
    const twoPiOverPitch = (Math.PI * 2) / pitch;

    const img = ctx.createImageData(width, height);
    const data = img.data;
    for (let y = 0; y < height; y++) {
      const yUp = y > 0 ? y - 1 : 0;
      const yDn = y < height - 1 ? y + 1 : height - 1;
      const dy = Math.max(1, yDn - yUp);
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const f = field[idx];

        const phase = f / pitch;
        const t = phase - Math.floor(phase);
        const ridge = Math.sin(t * Math.PI * 2);

        const xL = x > 0 ? x - 1 : 0;
        const xR = x < width - 1 ? x + 1 : width - 1;
        const dx = Math.max(1, xR - xL);
        const gx = (field[y * width + xR] - field[y * width + xL]) / dx;
        const gy = (field[yDn * width + x] - field[yUp * width + x]) / dy;

        // Surface slope = dh/dF * grad(F); shade it against the low sun.
        const dhdf = Math.cos(t * Math.PI * 2) * twoPiOverPitch * ridgeHeight;
        const lit = -dhdf * (gx * lx + gy * ly);

        // Where the band pinches the furrows past what the pixel grid can hold,
        // fade them out rather than let them alias. |grad F| gives the local
        // furrow frequency directly, and it is already computed for the lighting.
        const cycles = Math.sqrt(gx * gx + gy * gy) / pitch;
        const aa = 1 - smoothstep01((cycles - AA_FADE_START) / (AA_FADE_END - AA_FADE_START));

        const grain = (hash2(x, y, grainSeed) - 0.5) * sandGrain;
        let lum = 0.5 + (ridge * ridgeDepth * 0.5 + lit) * aa + grain;
        lum = lum < 0 ? 0 : lum > 1 ? 1 : lum;

        const p = idx * 4;
        data[p] = lr + (hr - lr) * lum;
        data[p + 1] = lg + (hg - lg) * lum;
        data[p + 2] = lb + (hb - lb) * lum;
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // ── Pass 3: the islands ─────────────────────────────────────────────────
    const mossColor = fgColors[2 % fgColors.length];
    const stoneColor = darken(fgColors[1 % fgColors.length], 0.35);
    const rimColor = lighten(stoneColor, 0.55);
    const shadeColor = darken(stoneColor, 0.45);

    for (let i = 0; i < stones.length; i++) {
      const s = stones[i];

      if (mossWidth > 0) {
        traceStone(ctx, s, 1 + mossWidth, 0, 0);
        ctx.fillStyle = mossColor;
        ctx.fill();
      }

      traceStone(ctx, s, 1, 0, 0);
      ctx.fillStyle = stoneColor;
      ctx.fill();

      // Rim arcs: stroke the outline shifted along ±sun and keep only what lands
      // inside the stone — a lit crescent facing the sun, a shaded one opposite.
      const rim = Math.max(1, s.r * 0.16);
      ctx.save();
      traceStone(ctx, s, 1, 0, 0);
      ctx.clip();
      ctx.lineWidth = rim * 2;
      ctx.strokeStyle = rimColor;
      traceStone(ctx, s, 1, lx * rim, ly * rim);
      ctx.stroke();
      ctx.strokeStyle = shadeColor;
      traceStone(ctx, s, 1, -lx * rim, -ly * rim);
      ctx.stroke();
      ctx.restore();
    }
  },
};
