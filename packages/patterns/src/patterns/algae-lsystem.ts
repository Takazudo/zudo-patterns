import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'iterations',
    label: 'Iterations',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'segmentLength',
    label: 'Segment Length',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// Expand Lindenmayer algae L-system: A->AB, B->A
function expandAlgae(axiom: string, iterations: number): string {
  let s = axiom;
  for (let i = 0; i < iterations; i++) {
    let next = '';
    for (const ch of s) {
      if (ch === 'A') next += 'AB';
      else if (ch === 'B') next += 'A';
      else next += ch;
    }
    s = next;
  }
  return s;
}

// scheme-mode: minimal-2
export const algaeLsystem: PatternGenerator = {
  name: 'algae-lsystem',
  displayName: 'Algae L-System',
  description: "Lindenmayer's original algae growth rule unrolled into a branching filament, segments budding and elongating by a fixed rewrite into a tidy organic thread lattice.",
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const iterations = Math.round(getParam(options, paramDefs, 'iterations'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const baseSegLen = getParam(options, paramDefs, 'segmentLength');
    const segLen = Math.max(2, (baseSegLen / granularity));

    // Expand the L-system (cap length so we don't get too huge a string)
    const cappedIters = Math.min(iterations, 12);
    const lstring = expandAlgae('A', cappedIters);

    // Draw in rows across the canvas like a filament lattice
    // Each row gets a horizontal slice of the lstring
    const rowHeight = Math.max(8, segLen * 1.5);
    const rows = Math.ceil(height / rowHeight) + 1;
    const charsPerRow = Math.ceil(width / segLen) + 4;
    const totalChars = lstring.length;

    const fg1 = fgColors[0 % fgColors.length];
    const fg2 = fgColors[1 % fgColors.length];

    ctx.lineWidth = Math.max(1, segLen * 0.15);
    ctx.lineCap = 'round';

    for (let row = 0; row < rows; row++) {
      const y = row * rowHeight + rowHeight * 0.5;
      const startIdx = (row * charsPerRow) % Math.max(1, totalChars);
      let x = -segLen;

      for (let ci = 0; ci < charsPerRow && ci < totalChars; ci++) {
        const idx = (startIdx + ci) % totalChars;
        const ch = lstring[idx];
        const nextX = x + segLen;

        ctx.strokeStyle = ch === 'A' ? fg1 : fg2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        // A segments go straight, B segments have a slight upward node
        if (ch === 'B') {
          ctx.lineTo(x + segLen * 0.5, y - segLen * 0.3);
          ctx.lineTo(nextX, y);
        } else {
          ctx.lineTo(nextX, y);
        }
        ctx.stroke();
        x = nextX;
      }
    }
  },
};
