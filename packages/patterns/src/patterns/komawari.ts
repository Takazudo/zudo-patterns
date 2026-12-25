import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

interface Point {
  x: number;
  y: number;
}

interface Panel {
  tl: Point;
  tr: Point;
  br: Point;
  bl: Point;
  colorIdx: number;
}

const FILL_SOLID = 0;
const FILL_SCREENTONE = 1;
const FILL_GRADIENT = 2;

// Split ratios: golden ratio, center, thirds — each weighted equally
const RATIO_CHOICES = [0.618, 0.5, 0.333, 0.667];

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'panelCount', label: 'Panel Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'gutterWidth', label: 'Gutter Width', min: 2, max: 20, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'borderWidth', label: 'Border Width', min: 1, max: 6, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'dynamicLevel', label: 'Dynamic Level', min: 0, max: 100, step: 1, defaultValue: 0 },
  {
    type: 'select',
    key: 'fillStyle',
    label: 'Fill Style',
    options: [
      { value: FILL_SOLID, label: 'Solid' },
      { value: FILL_SCREENTONE, label: 'Screentone' },
      { value: FILL_GRADIENT, label: 'Gradient' },
    ],
    defaultValue: FILL_SOLID,
  },
  // Pattern Granularity Refactor (pgen#2095/B4): replaces global zoom; default 1 = old zoom=1.
  granularityParam(),
  {
    // Screentone dot grid density: number of dots across max(w,h).
    // Hardcoded as max(w,h)/60 spacing (komawari.ts:139).
    key: 'screentoneDensity',
    label: 'Screentone Density',
    type: 'slider',
    min: 20,
    max: 120,
    step: 5,
    defaultValue: 60,
    advanced: true,
  },
  {
    // Screentone dot radius as a fraction of the dot spacing.
    // Hardcoded at 0.32 (komawari.ts:140).
    key: 'screentoneRadius',
    label: 'Screentone Dot Radius',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.32,
    advanced: true,
  },
  {
    // Split ratio jitter amplitude — how much the ratio varies around the base.
    // Hardcoded at 0.08 (komawari.ts:104: (rand()-0.5)*0.08).
    key: 'splitJitter',
    label: 'Split Jitter',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.08,
    advanced: true,
  },
];

/**
 * Komawari (コマ割り) — Recursive manga page grid divisions.
 * Recursively subdivides the canvas into panels with gutters and thick borders,
 * creating compositional layouts that evoke manga pages.
 */
// scheme-mode: semantic — bg + panel fills from fg pool; slot 1 reused for gutter strokes
export const komawari: PatternGenerator = {
  name: 'komawari',
  displayName: 'Komawari',
  description: 'Recursive manga page grid divisions with gutters and thick panel borders',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const panelCount = Math.round(getParam(options, paramDefs, 'panelCount'));
    const gutterWidth = getParam(options, paramDefs, 'gutterWidth') / granularity;
    const borderWidth = getParam(options, paramDefs, 'borderWidth') / granularity;
    const dynamicLevel = getParam(options, paramDefs, 'dynamicLevel');
    const fillStyleValue = Math.round(getParam(options, paramDefs, 'fillStyle'));
    const screentoneDensity = getParam(options, paramDefs, 'screentoneDensity');
    const screentoneRadius = getParam(options, paramDefs, 'screentoneRadius');
    const splitJitter = getParam(options, paramDefs, 'splitJitter');


    // Initial panel = full canvas
    const initialPanel: Panel = {
      tl: { x: 0, y: 0 },
      tr: { x: width, y: 0 },
      br: { x: width, y: height },
      bl: { x: 0, y: height },
      colorIdx: 0,
    };

    // Recursive subdivision: always split the largest panel
    const skewFactor = (dynamicLevel / 100) * 0.28;
    const panels: Panel[] = [initialPanel];

    for (let i = 1; i < panelCount; i++) {
      let largestIdx = 0;
      let largestArea = 0;
      for (let j = 0; j < panels.length; j++) {
        const area = panelArea(panels[j]);
        if (area > largestArea) {
          largestArea = area;
          largestIdx = j;
        }
      }

      const target = panels[largestIdx];

      // Choose split direction based on panel aspect ratio
      const pw = Math.max(target.tr.x, target.br.x) - Math.min(target.tl.x, target.bl.x);
      const ph = Math.max(target.bl.y, target.br.y) - Math.min(target.tl.y, target.tr.y);
      const dir: 'h' | 'v' = pw > ph ? 'v' : 'h';

      // Choose split ratio: golden ratio, thirds, or near-center
      const baseRatio = RATIO_CHOICES[Math.floor(rand() * RATIO_CHOICES.length)];
      const ratio = clamp(baseRatio + (rand() - 0.5) * splitJitter, 0.2, 0.8);

      // Skew for dynamic level — applied asymmetrically to create diagonal lines
      const skew = skewFactor * (rand() - 0.5) * 2;

      const [a, b] = splitPanel(target, ratio, dir, skew, gutterWidth);
      panels.splice(largestIdx, 1, a, b);
    }

    // Assign palette colors round-robin
    for (let i = 0; i < panels.length; i++) {
      panels[i].colorIdx = i % fgColors.length;
    }

    // Draw each panel's fill
    for (const panel of panels) {
      const color = fgColors[panel.colorIdx];
      const minX = Math.min(panel.tl.x, panel.tr.x, panel.br.x, panel.bl.x);
      const maxX = Math.max(panel.tl.x, panel.tr.x, panel.br.x, panel.bl.x);
      const minY = Math.min(panel.tl.y, panel.tr.y, panel.br.y, panel.bl.y);
      const maxY = Math.max(panel.tl.y, panel.tr.y, panel.br.y, panel.bl.y);

      ctx.save();
      tracePanelPath(ctx, panel);
      ctx.clip();

      if (fillStyleValue === FILL_SOLID) {
        ctx.fillStyle = color;
        ctx.fill();
      } else if (fillStyleValue === FILL_SCREENTONE) {
        // Base background fill
        ctx.fillStyle = bg;
        ctx.fillRect(minX - 1, minY - 1, maxX - minX + 2, maxY - minY + 2);

        // Regular dot grid (classic manga screentone) — all arcs in one path for performance
        const spacing = Math.max(width, height) / screentoneDensity;
        const dotRadius = spacing * screentoneRadius;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let y = Math.floor(minY / spacing) * spacing; y <= maxY + spacing; y += spacing) {
          for (let x = Math.floor(minX / spacing) * spacing; x <= maxX + spacing; x += spacing) {
            ctx.moveTo(x + dotRadius, y);
            ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      } else {
        // Gradient fill between this color and the next palette color
        const nextColor = fgColors[(panel.colorIdx + 1) % fgColors.length];
        const grad = ctx.createLinearGradient(minX, minY, maxX, maxY);
        grad.addColorStop(0, color);
        grad.addColorStop(1, nextColor);
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.restore();
    }

    // Draw thick black borders over all panels
    ctx.strokeStyle = getRole(colorScheme, 'fg');
    ctx.lineWidth = borderWidth;
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 3; // cap spike length at acute corners from diagonal splits

    for (const panel of panels) {
      tracePanelPath(ctx, panel);
      ctx.stroke();
    }
  },
};

/** Approximate area of a quadrilateral using the Shoelace formula */
function panelArea(panel: Panel): number {
  const { tl, tr, br, bl } = panel;
  return (
    0.5 *
    Math.abs(
      tl.x * tr.y -
        tr.x * tl.y +
        tr.x * br.y -
        br.x * tr.y +
        br.x * bl.y -
        bl.x * br.y +
        bl.x * tl.y -
        tl.x * bl.y,
    )
  );
}

/** Trace a quadrilateral path onto the canvas */
function tracePanelPath(ctx: CanvasRenderingContext2D, panel: Panel): void {
  ctx.beginPath();
  ctx.moveTo(panel.tl.x, panel.tl.y);
  ctx.lineTo(panel.tr.x, panel.tr.y);
  ctx.lineTo(panel.br.x, panel.br.y);
  ctx.lineTo(panel.bl.x, panel.bl.y);
  ctx.closePath();
}

/** Split a panel into two child panels with a gutter between them */
function splitPanel(
  panel: Panel,
  ratio: number,
  dir: 'h' | 'v',
  skew: number,
  gutterWidth: number,
): [Panel, Panel] {
  const halfGutter = gutterWidth / 2;
  const t1 = clamp(ratio + skew, 0.05, 0.95);
  const t2 = clamp(ratio - skew, 0.05, 0.95);

  if (dir === 'h') {
    // Horizontal split: dividing line goes from left edge to right edge
    // t1 = parameter on left edge (tl→bl), t2 = parameter on right edge (tr→br)
    const splitL = lerpPoint(panel.tl, panel.bl, t1);
    const splitR = lerpPoint(panel.tr, panel.br, t2);

    // Gutter offset along y-axis (primary direction of horizontal split)
    const upper: Panel = {
      tl: panel.tl,
      tr: panel.tr,
      br: { x: splitR.x, y: splitR.y - halfGutter },
      bl: { x: splitL.x, y: splitL.y - halfGutter },
      colorIdx: 0,
    };
    const lower: Panel = {
      tl: { x: splitL.x, y: splitL.y + halfGutter },
      tr: { x: splitR.x, y: splitR.y + halfGutter },
      br: panel.br,
      bl: panel.bl,
      colorIdx: 0,
    };
    return [upper, lower];
  } else {
    // Vertical split: dividing line goes from top edge to bottom edge
    // t1 = parameter on top edge (tl→tr), t2 = parameter on bottom edge (bl→br)
    const splitT = lerpPoint(panel.tl, panel.tr, t1);
    const splitB = lerpPoint(panel.bl, panel.br, t2);

    // Gutter offset along x-axis (primary direction of vertical split)
    const left: Panel = {
      tl: panel.tl,
      tr: { x: splitT.x - halfGutter, y: splitT.y },
      br: { x: splitB.x - halfGutter, y: splitB.y },
      bl: panel.bl,
      colorIdx: 0,
    };
    const right: Panel = {
      tl: { x: splitT.x + halfGutter, y: splitT.y },
      tr: panel.tr,
      br: panel.br,
      bl: { x: splitB.x + halfGutter, y: splitB.y },
      colorIdx: 0,
    };
    return [left, right];
  }
}

function lerpPoint(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
