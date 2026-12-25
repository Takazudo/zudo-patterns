import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'beadSize',
    label: 'Bead Size',
    type: 'slider',
    min: 6,
    max: 32,
    step: 2,
    defaultValue: 14,
  },
  {
    // Side length (in beads) of each bordered motif panel.
    key: 'panelBeads',
    label: 'Panel Size (beads)',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    // Roundness of each bead: 1 = circle, 0 = square tile.
    key: 'roundness',
    label: 'Bead Roundness',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.1,
    defaultValue: 0.85,
  },
  {
    // Visible gap between beads, as a fraction of the bead pitch (thread show-through).
    key: 'threadGap',
    label: 'Thread Gap',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.05,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Xhosa Beadwork Grid — South African isiXhosa beaded panels (ubuhlalu). A
 * dense lattice of small beads is divided into square motif panels; each panel
 * carries a diagonal or diamond motif picked out in a contrasting bead color
 * against a field color, ringed by a one-bead border, evoking strung
 * beadwork sewn onto cloth.
 */
// scheme-mode: semantic — bg + bead field/motif/border colors from fg pool
export const xhosaBeadworkGrid: PatternGenerator = {
  name: 'xhosa-beadwork-grid',
  displayName: 'Xhosa Beadwork Grid',
  description:
    'Xhosa beaded panels: a lattice of round beads grouped into bordered square motifs with diagonal and diamond accents in contrasting colors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bead = getParam(options, paramDefs, 'beadSize') / granularity;
    const panelBeads = Math.max(3, Math.round(getParam(options, paramDefs, 'panelBeads')));
    const roundness = getParam(options, paramDefs, 'roundness');
    const threadGap = getParam(options, paramDefs, 'threadGap');

    const pitch = bead;
    const drawSize = pitch * (1 - threadGap);
    const radius = (drawSize / 2) * roundness;

    const cols = Math.ceil(width / pitch) + 4;
    const rows = Math.ceil(height / pitch) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, pitch);

    // Per-panel color rotation, seeded.
    const baseOffset = Math.floor(rand() * fgColors.length);
    const borderColor = fgColors[Math.floor(rand() * fgColors.length)];

    const drawBead = (px: number, py: number, color: string) => {
      const x = px + (pitch - drawSize) / 2;
      const y = py + (pitch - drawSize) / 2;
      ctx.fillStyle = color;
      ctx.beginPath();
      // roundRect when rounded, plain rect when fully square.
      if (radius > 0.5) {
        ctx.roundRect(x, y, drawSize, drawSize, radius);
      } else {
        ctx.rect(x, y, drawSize, drawSize);
      }
      ctx.fill();
      // Subtle highlight gives the bead a glassy, strung look.
      ctx.fillStyle = withAlpha('#ffffff', 0.12);
      ctx.beginPath();
      ctx.arc(x + drawSize * 0.32, y + drawSize * 0.32, drawSize * 0.18, 0, Math.PI * 2);
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      const py = row * pitch + oy;
      if (py > height || py + pitch < 0) continue;
      // Which panel row this bead belongs to and its local index within the panel.
      const panelRow = Math.floor((row + 1000 * panelBeads) / panelBeads);
      const lr = ((row % panelBeads) + panelBeads) % panelBeads;

      for (let col = -2; col < cols; col++) {
        const px = col * pitch + ox;
        if (px > width || px + pitch < 0) continue;
        const panelCol = Math.floor((col + 1000 * panelBeads) / panelBeads);
        const lc = ((col % panelBeads) + panelBeads) % panelBeads;

        const fieldColor = fgColors[(panelRow + panelCol + baseOffset) % fgColors.length];
        const motifColor = fgColors[(panelRow + panelCol + baseOffset + 3) % fgColors.length];

        // One-bead border around each panel.
        const isBorder = lr === 0 || lc === 0 || lr === panelBeads - 1 || lc === panelBeads - 1;
        // Diamond/diagonal motif inside the panel.
        const mid = (panelBeads - 1) / 2;
        const diamond = Math.abs(lr - mid) + Math.abs(lc - mid) <= mid - 0.5;

        let color: string;
        if (isBorder) {
          color = borderColor;
        } else if (diamond) {
          color = motifColor;
        } else {
          color = fieldColor;
        }
        drawBead(px, py, color);
      }
    }
  },
};
