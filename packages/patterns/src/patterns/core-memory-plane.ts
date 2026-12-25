import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  hexToRgb,
  darken,
  lighten,
  lerpColor,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'corePitch',
    label: 'Core Pitch (Cores Across)',
    type: 'slider',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'tiltJitter',
    label: 'Tilt Jitter',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    key: 'ringThickness',
    label: 'Ring Thickness',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.4,
  },
  {
    // 3-wire (X select, Y select, sense) vs 4-wire (adds an inhibit wire).
    key: 'wireScheme',
    label: 'Wire Scheme',
    type: 'select',
    options: [
      { value: 3, label: '3-wire' },
      { value: 4, label: '4-wire' },
    ],
    defaultValue: 3,
  },
  {
    key: 'foreshorten',
    label: 'Foreshorten Ratio',
    type: 'slider',
    min: 0.4,
    max: 0.85,
    step: 0.01,
    defaultValue: 0.62,
  },
  // B-type granularity: folds into the core pitch so higher = denser lattice.
  granularityParam(),
];

const TAU = Math.PI * 2;
const QUARTER = Math.PI / 4;

interface Core {
  cx: number;
  cy: number;
  r: number;
  c: number;
  tilt: number;
}

/** Rec. 601 luminance (0–255) of a hex color. */
function luma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Nudge `hex` away from the background when the palette pairs the ferrite tone
 * too close to `bg`, so the toroids never wash out and leave only a bare wire
 * grid (which would read like a flat crosspoint schematic, not a core plane).
 */
function ensureContrast(hex: string, bg: string, minDelta: number): string {
  if (Math.abs(luma(hex) - luma(bg)) >= minDelta) return hex;
  return luma(bg) > 128 ? darken(hex, 0.5) : lighten(hex, 0.6);
}

/**
 * Core Memory Plane — a magnetic-core memory plane woven from ferrite toroids.
 *
 * Cores sit on a 45°-rotated square lattice: each row is one +45° X-select wire,
 * each column one −45° Y-select wire, and a serpentine sense wire runs through
 * whole horizontal rows. Wires are laid down first; each core is then a
 * foreshortened, tilted ellipse (a donut seen edge-on) stroked over them, so the
 * near rim occludes the wire. Finally, clipping to each ring's inner hole, the
 * crossing wire segments are re-stroked on top — the wire vanishes under the
 * ferrite band and reappears through the hole: true over-and-under between a
 * line and a torus, nowhere else in the library.
 */
// scheme-mode: semantic — ferrite from fgColors[0], select/sense wires from the fg pool (ramp-synthesized when hues run out)
export const coreMemoryPlane: PatternGenerator = {
  name: 'core-memory-plane',
  displayName: 'Core Memory Plane',
  description:
    'A magnetic-core memory plane: a diamond lattice of foreshortened ferrite toroids tilted on the diagonal, each hand-threaded onto crossing 45-degree X and Y select wires plus a serpentine sense wire that vanishes under every near rim and reappears through the ring hole.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const coresAcross = Math.max(4, Math.round(getParam(options, paramDefs, 'corePitch')));
    const tiltJitter = getParam(options, paramDefs, 'tiltJitter');
    const ringThickness = getParam(options, paramDefs, 'ringThickness');
    const wireCount = Math.round(getParam(options, paramDefs, 'wireScheme')) >= 4 ? 4 : 3;
    const fore = getParam(options, paramDefs, 'foreshorten');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);

    // --- Colour ramp. ferrite = darkest tone; wires ascend from it. Real
    // palette hues when available, otherwise a synthesized graded ramp so the
    // ferrite-vs-wire and wire-vs-wire distinctions survive a two-colour sweep.
    const base = fgColors[0];
    const N = wireCount + 1;
    const tone = (i: number): string =>
      fgColors.length >= N
        ? fgColors[i % fgColors.length]
        : lerpColor(darken(base, 0.6), lighten(base, 0.65), N <= 1 ? 0 : i / (N - 1));
    const ferrite = ensureContrast(tone(0), bg, 55);
    const specular = lighten(ferrite, 0.55);
    const wireColor = (k: number): string => tone(1 + (k % wireCount));

    // --- Lattice pitch, clamped so the whole lattice stays within the 40×40 =
    // 1600 core cap (mandatory workload cap).
    const minPitch = (width + height) / 38;
    const pitch = Math.max(minPitch, minDim / coresAcross / granularity);
    const halfDiag = pitch / 2;
    const n = Math.min(40, Math.ceil((width + height) / pitch) + 1);

    const ringR = pitch * 0.33;
    const band = Math.max(1, ringR * ringThickness);
    const holeR = Math.max(0.8, ringR - band / 2);
    const selectW = Math.max(1, pitch * 0.05);
    const senseW = Math.max(1, pitch * 0.04);
    const seg = ringR; // half-length of a threaded wire segment inside a hole

    const margin = pitch;
    const cores: Core[] = [];
    const rowAnchor = new Map<number, Core>();
    const colAnchor = new Map<number, Core>();
    const senseRows = new Map<number, Core[]>();

    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const a = c - (n - 1) / 2;
        const b = r - (n - 1) / 2;
        const cx = width / 2 + (a - b) * halfDiag;
        const cy = height / 2 + (a + b) * halfDiag;
        // Per-core tilt jitter — draw rand() unconditionally per created core.
        const jitter = (rand() - 0.5) * 2 * tiltJitter;
        if (cx < -margin || cx > width + margin || cy < -margin || cy > height + margin) continue;
        const tilt = ((r + c) % 2 === 0 ? QUARTER : -QUARTER) + jitter;
        const core: Core = { cx, cy, r, c, tilt };
        cores.push(core);
        if (!rowAnchor.has(r)) rowAnchor.set(r, core);
        if (!colAnchor.has(c)) colAnchor.set(c, core);
        const k = r + c; // constant → same screen row (horizontal band)
        const arr = senseRows.get(k);
        if (arr) arr.push(core);
        else senseRows.set(k, [core]);
      }
    }

    const drawLineThrough = (px: number, py: number, dx: number, dy: number): void => {
      const L = width + height;
      ctx.beginPath();
      ctx.moveTo(px - dx * L, py - dy * L);
      ctx.lineTo(px + dx * L, py + dy * L);
      ctx.stroke();
    };

    // Where the infinite wire through (px,py) along (dx,dy) crosses the canvas
    // rectangle — used to drop a solder pad at each margin exit.
    const rectExits = (px: number, py: number, dx: number, dy: number): [number, number][] => {
      const ts: number[] = [
        (0 - px) / dx,
        (width - px) / dx,
        (0 - py) / dy,
        (height - py) / dy,
      ];
      const pts: [number, number][] = [];
      for (const t of ts) {
        const x = px + dx * t;
        const y = py + dy * t;
        if (x >= -0.5 && x <= width + 0.5 && y >= -0.5 && y <= height + 0.5) pts.push([x, y]);
      }
      return pts;
    };

    const INV_SQRT2 = 1 / Math.SQRT2;

    // ---- Pass 1: wires, laid down BEHIND the rings. ----
    ctx.lineCap = 'round';

    // X select — one +45° line per row.
    ctx.strokeStyle = wireColor(0);
    ctx.lineWidth = selectW;
    for (const core of rowAnchor.values()) {
      drawLineThrough(core.cx, core.cy, INV_SQRT2, INV_SQRT2);
    }

    // Y select — one −45° line per column.
    ctx.strokeStyle = wireColor(1);
    ctx.lineWidth = selectW;
    for (const core of colAnchor.values()) {
      drawLineThrough(core.cx, core.cy, INV_SQRT2, -INV_SQRT2);
    }

    // Sense — a serpentine through whole horizontal rows (a shallower angle).
    const senseKeys = [...senseRows.keys()].sort((p, q) => p - q);
    ctx.strokeStyle = wireColor(2);
    ctx.lineWidth = senseW;
    ctx.beginPath();
    let started = false;
    senseKeys.forEach((k, idx) => {
      const row = senseRows.get(k)!.slice().sort((p, q) => p.cx - q.cx);
      const ordered = idx % 2 === 0 ? row : row.reverse();
      for (const core of ordered) {
        if (!started) {
          ctx.moveTo(core.cx, core.cy);
          started = true;
        } else {
          ctx.lineTo(core.cx, core.cy);
        }
      }
    });
    ctx.stroke();

    // Inhibit (4-wire scheme) — a serpentine through whole vertical columns.
    if (wireCount === 4) {
      const colGroups = new Map<number, Core[]>();
      for (const core of cores) {
        const m = core.c - core.r; // constant → same screen column
        const arr = colGroups.get(m);
        if (arr) arr.push(core);
        else colGroups.set(m, [core]);
      }
      const colKeys = [...colGroups.keys()].sort((p, q) => p - q);
      ctx.strokeStyle = wireColor(3);
      ctx.lineWidth = senseW;
      ctx.beginPath();
      let vstarted = false;
      colKeys.forEach((m, idx) => {
        const col = colGroups.get(m)!.slice().sort((p, q) => p.cy - q.cy);
        const ordered = idx % 2 === 0 ? col : col.reverse();
        for (const core of ordered) {
          if (!vstarted) {
            ctx.moveTo(core.cx, core.cy);
            vstarted = true;
          } else {
            ctx.lineTo(core.cx, core.cy);
          }
        }
      });
      ctx.stroke();
    }

    // ---- Pass 2: ferrite rings + speculars, back-to-front. ----
    const ordered = cores.slice().sort((p, q) => p.cy - q.cy || p.cx - q.cx);
    for (const core of ordered) {
      ctx.strokeStyle = ferrite;
      ctx.lineWidth = band;
      ctx.beginPath();
      ctx.ellipse(core.cx, core.cy, ringR, ringR * fore, core.tilt, 0, TAU);
      ctx.stroke();

      // Specular glint on the ring's upper-left.
      ctx.strokeStyle = specular;
      ctx.lineWidth = Math.max(0.75, band * 0.4);
      ctx.beginPath();
      ctx.ellipse(core.cx, core.cy, ringR, ringR * fore, core.tilt, Math.PI * 1.05, Math.PI * 1.55);
      ctx.stroke();
    }

    // ---- Pass 3: threading — re-stroke each core's wires inside its hole. ----
    ctx.lineCap = 'round';
    for (const core of ordered) {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(core.cx, core.cy, holeR, holeR * fore, core.tilt, 0, TAU);
      ctx.clip();

      // X select (+45°) through the hole.
      ctx.strokeStyle = wireColor(0);
      ctx.lineWidth = selectW;
      ctx.beginPath();
      ctx.moveTo(core.cx - seg * INV_SQRT2, core.cy - seg * INV_SQRT2);
      ctx.lineTo(core.cx + seg * INV_SQRT2, core.cy + seg * INV_SQRT2);
      ctx.stroke();

      // Y select (−45°) through the hole.
      ctx.strokeStyle = wireColor(1);
      ctx.beginPath();
      ctx.moveTo(core.cx - seg * INV_SQRT2, core.cy + seg * INV_SQRT2);
      ctx.lineTo(core.cx + seg * INV_SQRT2, core.cy - seg * INV_SQRT2);
      ctx.stroke();

      // Sense (near-horizontal) through the hole.
      ctx.strokeStyle = wireColor(2);
      ctx.lineWidth = senseW;
      ctx.beginPath();
      ctx.moveTo(core.cx - seg, core.cy);
      ctx.lineTo(core.cx + seg, core.cy);
      ctx.stroke();

      // Inhibit (near-vertical) through the hole.
      if (wireCount === 4) {
        ctx.strokeStyle = wireColor(3);
        ctx.beginPath();
        ctx.moveTo(core.cx, core.cy - seg);
        ctx.lineTo(core.cx, core.cy + seg);
        ctx.stroke();
      }

      ctx.restore();
    }

    // ---- Pass 4: solder termination pads where select wires exit the margins. ----
    const solder = lighten(ferrite, 0.3);
    const padR = Math.max(1.5, selectW * 1.6);
    ctx.fillStyle = solder;
    const dropPads = (anchors: Iterable<Core>, dx: number, dy: number): void => {
      for (const core of anchors) {
        for (const [px, py] of rectExits(core.cx, core.cy, dx, dy)) {
          ctx.beginPath();
          ctx.arc(px, py, padR, 0, TAU);
          ctx.fill();
        }
      }
    };
    dropPads(rowAnchor.values(), INV_SQRT2, INV_SQRT2);
    dropPads(colAnchor.values(), INV_SQRT2, -INV_SQRT2);
  },
};
