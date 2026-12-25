import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_PANEL_AXIS = 32;
const paramDefs: ParamDef[] = [
  granularityParam(),
  { type: 'slider', key: 'rungCount', label: 'Rung Count', min: 3, max: 10, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'branchRate', label: 'Parallel Branches', min: 0, max: 0.9, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'contactCount', label: 'Contacts per Rung', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'coilSpacing', label: 'Coil Spacing', min: 0.08, max: 0.24, step: 0.01, defaultValue: 0.14 },
  { type: 'slider', key: 'labelDensity', label: 'Cross-reference Labels', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
];

export interface LadderContact {
  normallyClosed: boolean;
  coilReference: number;
}

export interface LadderBranch {
  startContact: number;
  endContact: number;
  contacts: LadderContact[];
}

export interface LadderRung {
  index: number;
  contacts: LadderContact[];
  branch: LadderBranch | null;
  coilId: number;
}

export interface RelayLadderModel {
  rungs: LadderRung[];
}

/** Deterministic IEC rung grammar with branches that always split and rejoin before the coil. */
export function buildRelayLadder(rungCount: number, branchRate: number, contactCount: number): RelayLadderModel {
  const count = Math.max(3, Math.min(10, Math.round(rungCount)));
  const contactsPerRung = Math.max(1, Math.min(5, Math.round(contactCount)));
  const rate = Math.max(0, Math.min(0.9, branchRate));
  const rungs = Array.from({ length: count }, (_, rungIndex) => {
    const contacts = Array.from({ length: contactsPerRung }, (_, contactIndex) => ({
      normallyClosed: (rungIndex + contactIndex * 2) % 3 === 1,
      coilReference: ((rungIndex + contactIndex + 1) % count) + 1,
    }));
    const score = ((rungIndex * 43 + contactsPerRung * 17) % 101) / 101;
    const hasBranch = contactsPerRung >= 2 && score < rate;
    const startContact = rungIndex % Math.max(1, contactsPerRung - 1);
    const endContact = Math.min(contactsPerRung, startContact + 1 + (rungIndex % Math.max(1, contactsPerRung - startContact)));
    const branch = hasBranch ? {
      startContact,
      endContact,
      contacts: [{ normallyClosed: rungIndex % 2 === 0, coilReference: ((rungIndex + 2) % count) + 1 }],
    } : null;
    return { index: rungIndex, contacts, branch, coilId: rungIndex + 1 };
  });
  return { rungs };
}

function drawContact(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, contact: LadderContact, color: string): void {
  const mark = width * 0.18;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.7, width * 0.055);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + mark, y);
  ctx.moveTo(x + mark, y - width * 0.19);
  ctx.lineTo(x + mark, y + width * 0.19);
  ctx.moveTo(x + width - mark, y - width * 0.19);
  ctx.lineTo(x + width - mark, y + width * 0.19);
  ctx.moveTo(x + width - mark, y);
  ctx.lineTo(x + width, y);
  if (contact.normallyClosed) {
    ctx.moveTo(x + mark * 0.76, y + width * 0.24);
    ctx.lineTo(x + width - mark * 0.76, y - width * 0.24);
  }
  ctx.stroke();
}

function drawCoil(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.8, radius * 0.22);
  ctx.beginPath();
  ctx.arc(x - radius * 0.36, y, radius, -Math.PI / 2, Math.PI / 2, true);
  ctx.moveTo(x + radius * 0.36, y + radius);
  ctx.arc(x + radius * 0.36, y, radius, Math.PI / 2, -Math.PI / 2, true);
  ctx.stroke();
}

function drawLadderPanel(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, model: RelayLadderModel, coilSpacing: number, labelDensity: number, rail: string, logic: string, notation: string): void {
  const left = x + width * 0.08;
  const right = x + width * 0.92;
  const top = y + height * 0.08;
  const bottom = y + height * 0.92;
  const rungPitch = (bottom - top) / Math.max(1, model.rungs.length - 1);
  ctx.strokeStyle = rail;
  ctx.lineWidth = Math.max(1.2, width * 0.012);
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(left, y + height);
  ctx.moveTo(right, y);
  ctx.lineTo(right, y + height);
  ctx.stroke();

  for (const rung of model.rungs) {
    const cy = top + rung.index * rungPitch;
    const coilX = right - width * coilSpacing;
    const contactStart = left + width * 0.09;
    const contactEnd = coilX - width * 0.1;
    const slot = (contactEnd - contactStart) / rung.contacts.length;
    const coilRadius = width * 0.018;
    const coilHalfSpan = coilRadius * 1.36;
    ctx.strokeStyle = logic;
    ctx.lineWidth = Math.max(0.75, width * 0.006);
    ctx.beginPath();
    ctx.moveTo(left, cy);
    ctx.lineTo(contactStart, cy);
    ctx.moveTo(contactEnd, cy);
    ctx.lineTo(coilX - coilHalfSpan, cy);
    ctx.moveTo(coilX + coilHalfSpan, cy);
    ctx.lineTo(right, cy);
    ctx.stroke();
    rung.contacts.forEach((contact, index) => drawContact(ctx, contactStart + index * slot, cy, slot, contact, logic));

    if (rung.branch) {
      const branchLeft = contactStart + rung.branch.startContact * slot;
      const branchRight = contactStart + rung.branch.endContact * slot;
      const branchY = cy + Math.min(rungPitch * 0.38, height * 0.045);
      const branchContactX = branchLeft + (branchRight - branchLeft) * 0.2;
      const branchContactWidth = (branchRight - branchLeft) * 0.6;
      ctx.strokeStyle = logic;
      ctx.beginPath();
      ctx.moveTo(branchLeft, cy);
      ctx.lineTo(branchLeft, branchY);
      ctx.lineTo(branchContactX, branchY);
      ctx.moveTo(branchContactX + branchContactWidth, branchY);
      ctx.lineTo(branchRight, branchY);
      ctx.lineTo(branchRight, cy);
      ctx.stroke();
      const branchContact = rung.branch.contacts[0];
      drawContact(ctx, branchContactX, branchY, branchContactWidth, branchContact, logic);
    }
    drawCoil(ctx, coilX, cy, coilRadius, logic);

    if (labelDensity > 0 && (rung.index + 0.5) / model.rungs.length <= labelDensity) {
      ctx.fillStyle = notation;
      ctx.font = `${Math.max(6, Math.round(width * 0.028))}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`K${rung.coilId}`, coilX, cy - width * 0.025);
      const reference = rung.contacts[0].coilReference;
      ctx.textAlign = 'left';
      ctx.fillText(`/${reference}`, left + width * 0.015, cy - width * 0.012);
    }
  }
}

// scheme-mode: semantic — palette-derived IEC rails, contacts, branches, coils, and references
export const relayLadderLogic: PatternGenerator = {
  name: 'relay-ladder-logic',
  displayName: 'Relay Ladder Logic',
  description: 'IEC-style twin-rail relay logic with valid series contacts, NO/NC symbols, parallel branch paths, output coils, and coil cross-references.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const rungCount = getParam(options, paramDefs, 'rungCount');
    const branchRate = getParam(options, paramDefs, 'branchRate');
    const contactCount = getParam(options, paramDefs, 'contactCount');
    const coilSpacing = getParam(options, paramDefs, 'coilSpacing');
    const labelDensity = getParam(options, paramDefs, 'labelDensity');
    const model = buildRelayLadder(rungCount, branchRate, contactCount);
    const minDim = Math.max(1, Math.min(width, height));
    const panelW = Math.max(90, (minDim * 0.72) / granularity);
    const panelH = panelW * 0.74;
    const { ox } = centeredGridOrigin(width, height, panelW);
    const { oy } = centeredGridOrigin(width, height, panelH);
    const columns = Math.min(MAX_PANEL_AXIS, Math.ceil(width / panelW) + 4);
    const rows = Math.min(MAX_PANEL_AXIS, Math.ceil(height / panelH) + 4);
    const rail = fgColors[0];
    const logic = fgColors[1 % fgColors.length];
    const notation = fgColors[2 % fgColors.length];
    for (let row = -2; row < rows - 2; row++) {
      for (let column = -2; column < columns - 2; column++) {
        drawLadderPanel(ctx, column * panelW + ox, row * panelH + oy, panelW, panelH, model, coilSpacing, labelDensity, rail, logic, withAlpha(notation, 0.82));
      }
    }
  },
};
