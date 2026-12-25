/**
 * Nami structural parity regressions for pgen#4737 / pgen#4742.
 *
 * The full seeded CPU/GPU captures live in the visual-regression spec. These
 * focused checks pin the shader math that caused the reported blank cells, so
 * the topology gate still runs on machines without WebGL hardware.
 */
import { describe, expect, it } from 'vitest';
import { nami } from '../nami.js';

interface SeigaihaHit {
  readonly row: number;
  readonly col: number;
  readonly rings: readonly number[];
}

function gpuSeigaihaHit(
  fx: number,
  fy: number,
  width: number,
  height: number,
  cellSize: number,
  density: number,
  lineWidth: number,
): SeigaihaHit {
  const diameter = Math.max(2, cellSize * 2);
  const ox = width / 2 - Math.round((width / 2) / cellSize) * cellSize;
  const oy = height / 2 - Math.round((height / 2) / cellSize) * cellSize;
  const row = Math.floor((fy - oy) / cellSize) + 1;
  const xOff = row % 2 === 0 ? ox : ox + cellSize;
  const col = Math.round((fx - xOff) / diameter);
  const dist = Math.hypot(fx - (col * diameter + xOff), fy - (row * cellSize + oy));
  if (fy - (row * cellSize + oy) > 0) return { row, col, rings: [] };

  const rings: number[] = [];
  for (let i = 1; i <= density; i++) {
    const radius = cellSize * (i / density);
    if (Math.abs(dist - radius) <= lineWidth / 2 + 0.5) rings.push(i);
  }
  return { row, col, rings };
}

describe('nami seeded CPU/GPU structure (#4737, #4742)', () => {
  it('selects the nearest Seigaiha center on both sides of a cell', () => {
    // pgen#4737 fixture: 400², cellSize=90, density=8, lineWidth=2. At this
    // centered-grid phase row 1 has a center at x=110. These symmetric samples
    // lie on the same outer arc. The old floor(colF) math sent the left sample
    // to the previous center and left it blank while painting the right sample.
    const left = gpuSeigaihaHit(32.5, 65, 400, 400, 90, 8, 2);
    const right = gpuSeigaihaHit(187.5, 65, 400, 400, 90, 8, 2);
    expect(left.rings).toContain(8);
    expect(right.rings).toContain(8);
    expect(Math.abs(left.col)).toBe(0);
    expect(Math.abs(right.col)).toBe(0);
  });

  it('represents thin concentric strokes rather than filled radial bands', () => {
    // A point midway between the density=8 radii is background in Canvas2D.
    // The former annulus shader colored every such point and changed Seigaiha
    // from linework into solid wedges.
    const betweenRings = gpuSeigaihaHit(110, 93, 400, 400, 90, 8, 2);
    expect(betweenRings.rings).toEqual([]);
  });

  it('rounds half-cell grid origins toward positive infinity on every driver (#6756)', async () => {
    const source = await nami.gpu!.loadFragSource();
    expect(source).toContain('cxC - floor(cxC / rowHeight + 0.5) * rowHeight');
    expect(source).toContain('cyC - floor(cyC / rowHeight + 0.5) * rowHeight');
  });

  it('keeps the canonical nearest-center and stroke-compositing source guards', async () => {
    const source = await nami.gpu!.loadFragSource();
    expect(source).toMatch(/int\s+col\s*=\s*int\(round\(colF\)\)/);
    expect(source).toContain('float strokeDistance = abs(dist - radius);');
    expect(source).toContain('result = mix(result, paletteRGB(colorIndex + 1), coverage);');
    expect(source).not.toMatch(/dist\s*<=\s*rO\s*&&\s*dist\s*>\s*rI/);
    expect(source).not.toMatch(/round\(u_cellSize \* (?:2\.0|u_wavelengthRatio|3\.14159265358979323846)\)/);
  });

  it('retains all three style branches and the seven-slot short-palette buckets', async () => {
    const source = await nami.gpu!.loadFragSource();
    expect(source).toContain('renderSeigaiha(fragCoord)');
    expect(source).toContain('renderNamiGashira(fragCoord)');
    expect(source).toContain('renderUneri(fragCoord)');
    expect(source.match(/const (?:int|float)\s+FG_COUNT\s*=\s*7/g)).toHaveLength(3);
  });

  it('paints Nami-gashira layers in CPU order and does not cap dense Uneri at 100 lines', async () => {
    const source = await nami.gpu!.loadFragSource();
    expect(source).toMatch(/for \(int layerIndex = 0; layerIndex < MAX_LAYERS; layerIndex\+\+\)/);
    expect(source).toContain('int centerI = int(round((fy + lineSpacing - oyU) / lineSpacing));');
    expect(source).toContain('const int LINE_RADIUS = 16;');
    expect(source).not.toContain('const int MAX_LINES = 100;');
  });
});
