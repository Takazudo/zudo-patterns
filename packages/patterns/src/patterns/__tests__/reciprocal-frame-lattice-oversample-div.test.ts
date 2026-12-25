import { describe, expect, it } from 'vitest';
import { getLogicalParam } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../../oversample.js';
import type { ColorScheme, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  reciprocalFrameLattice,
  resolveReciprocalGranularity,
} from '../reciprocal-frame-lattice.js';

const COLOR_SCHEME: ColorScheme = {
  id: 'reciprocal-oversample-test',
  name: 'Reciprocal oversample test',
  palette: ['#000000', '#ffffff'],
};

function options(granularity: number): PatternOptions {
  return {
    width: 400,
    height: 400,
    rand: () => 0.5,
    colorScheme: COLOR_SCHEME,
    params: { granularity },
  };
}

describe('reciprocal-frame-lattice DIV oversample consumption (#4987)', () => {
  const defs = reciprocalFrameLattice.paramDefs ?? [];

  it('keeps direct input bounded while consuming a trusted value below the UI minimum', () => {
    const direct = options(-999);
    expect(resolveReciprocalGranularity(direct)).toBe(0.2);

    const oversampled = withOversampleCompensation(
      options(0.2),
      defs,
      reciprocalFrameLattice.name,
      3,
    );

    expect(getLogicalParam(oversampled, defs, 'granularity')).toBe(0.2);
    expect(oversampled.params?.granularity).toBe(0.2);
    expect(resolveReciprocalGranularity({ ...oversampled })).toBeCloseTo(0.2 / 3, 12);
  });
});
