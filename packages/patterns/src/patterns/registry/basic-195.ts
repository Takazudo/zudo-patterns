import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { pcbTraceRouting } from '../pcb-trace-routing.js';
import { nodeLinkNetwork } from '../node-link-network.js';
import { flowGraphMesh } from '../flow-graph-mesh.js';
import { meshNetWeave } from '../mesh-net-weave.js';
import { busRoutingLanes } from '../bus-routing-lanes.js';
import { viaGridArray } from '../via-grid-array.js';
import { dataflowWeb } from '../dataflow-web.js';
import { circuitRoadNet } from '../circuit-road-net.js';
import { circuitBoardTiles } from '../circuit-board-tiles.js';
import { chipPadArray } from '../chip-pad-array.js';
import { ribbonCableBundle } from '../ribbon-cable-bundle.js';
import { traceFanout } from '../trace-fanout.js';

// Batch 195 — circuits-networks +12 (static) (epic pgen#2960)
export const basic195: PatternGenerator[] = [
  pcbTraceRouting,
  nodeLinkNetwork,
  flowGraphMesh,
  meshNetWeave,
  busRoutingLanes,
  viaGridArray,
  dataflowWeb,
  circuitRoadNet,
  circuitBoardTiles,
  chipPadArray,
  ribbonCableBundle,
  traceFanout,
];
