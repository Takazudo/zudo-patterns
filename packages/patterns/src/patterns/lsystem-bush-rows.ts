import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 4,
    modulationProfile: 'structural',
  },
  {
    key: 'plants',
    label: 'Plants Per Row',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'angleDeg',
    label: 'Branch Angle',
    type: 'slider',
    min: 12,
    max: 40,
    step: 1,
    defaultValue: 25,
  },
  {
    key: 'lineWidth',
    label: 'Stem Width',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_DEPTH = 6;

/**
 * Classic bracketed L-system bush: axiom X, rules
 *   X -> F+[[X]-X]-F[-FX]+X   F -> FF
 * with []  push/pop turtle state and +/- turning. Expansion is bounded by
 * MAX_DEPTH so the string length never explodes.
 */
function expand(depth: number): string {
  let s = 'X';
  for (let i = 0; i < depth; i++) {
    let next = '';
    for (const c of s) {
      if (c === 'X') next += 'F+[[X]-X]-F[-FX]+X';
      else if (c === 'F') next += 'FF';
      else next += c;
    }
    s = next;
  }
  return s;
}

// scheme-mode: indexed — branch depth chooses the fg color band
export const lsystemBushRows: PatternGenerator = {
  name: 'lsystem-bush-rows',
  displayName: 'L-System Bush Rows',
  description: 'Rows of bracketed L-system bushes — recursively branching turtle plants growing upward',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const plants = Math.max(1, Math.round(getParam(options, paramDefs, 'plants')));
    const angleDeg = getParam(options, paramDefs, 'angleDeg');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      1,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );
    const seq = expand(depth);
    const turn = (angleDeg * Math.PI) / 180;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const colW = width / plants;
    const colorBase = Math.floor(colorStart);
    // Step length so the plant roughly fills the column height.
    const step = (Math.min(colW, height) * 0.85) / Math.pow(2, depth);

    for (let p = 0; p < plants; p++) {
      const startX = (p + 0.5) * colW;
      const startY = height * 0.98;
      let x = startX;
      let y = startY;
      let angle = -Math.PI / 2; // pointing up
      const stack: Array<{ x: number; y: number; angle: number; level: number }> = [];
      let level = 0;
      ctx.strokeStyle = fgColors[(colorBase + p) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (const c of seq) {
        if (c === 'F') {
          const nx = x + Math.cos(angle) * step;
          const ny = y + Math.sin(angle) * step;
          ctx.strokeStyle = fgColors[(colorBase + level) % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(nx, ny);
          ctx.stroke();
          x = nx;
          y = ny;
        } else if (c === '+') {
          angle += turn;
        } else if (c === '-') {
          angle -= turn;
        } else if (c === '[') {
          stack.push({ x, y, angle, level });
          level++;
        } else if (c === ']') {
          const st = stack.pop();
          if (st) {
            x = st.x;
            y = st.y;
            angle = st.angle;
            level = st.level;
          }
        }
      }
    }
  },
};
