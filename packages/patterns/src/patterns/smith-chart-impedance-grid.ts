import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'smith-chart-impedance-grid';

// scheme-mode: semantic - bg + impedance-circle chart lines from fg pool
export const smithChartImpedanceGrid: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Smith Chart Impedance Grid',
    description:
      'Tiled RF impedance charts with nested resistance and reactance arcs, central axes, and circular transmission-line plotting grids.',
  }),
};
