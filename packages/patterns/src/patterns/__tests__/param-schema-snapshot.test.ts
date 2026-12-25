/**
 * Safety-gate snapshot for every generator that declares a 'granularity' param.
 *
 * Purpose: catch silent schema regressions (label flip, granularity flip,
 * value change) that the render-output tests cannot see because they run at
 * default params and are blind to metadata fields.
 *
 * Read field-by-field so that a change in field ORDER on the source object
 * does NOT produce a spurious snapshot difference.
 */
import { describe, it, expect } from 'vitest';
import type { SliderParamDef } from '@takazudo/zudo-patterns-sdk';
import { patternRegistry } from '../index.js';

type GranularitySnapshot = {
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  granularity: boolean | undefined;
};

describe('param-schema-snapshot — granularity params', () => {
  it('matches baseline snapshot for every generator with a granularity param', () => {
    const snapshots: Record<string, GranularitySnapshot> = {};

    // Collect in sorted order so snapshot is stable across registry reorder.
    const sorted = [...patternRegistry].sort((a, b) => a.name.localeCompare(b.name));

    for (const gen of sorted) {
      if (!gen.paramDefs) continue;
      const gDef = gen.paramDefs.find(
        (p) => p.key === 'granularity' && p.type === 'slider',
      ) as SliderParamDef | undefined;
      if (!gDef) continue;

      snapshots[gen.name] = {
        label: gDef.label,
        min: gDef.min,
        max: gDef.max,
        step: gDef.step,
        defaultValue: gDef.defaultValue,
        granularity: gDef.granularity,
      };
    }

    expect(snapshots).toMatchSnapshot();
  });
});
