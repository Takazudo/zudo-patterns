import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { makeStaticExpansionPattern } from '../static-expansion-30.js';

const PATTERN_NAME = 'seismic-fault-trace-map';

// scheme-mode: semantic - bg + strata, fault traces, and epicenter dots from fg pool
export const seismicFaultTraceMap: PatternGenerator = {
  name: PATTERN_NAME,
  ...makeStaticExpansionPattern({
    name: PATTERN_NAME,
    displayName: 'Seismic Fault Trace Map',
    description:
      'Layered geological strata crossed by jagged fault traces and scattered epicenter dots, like a seismic hazard survey sheet.',
  }),
};
