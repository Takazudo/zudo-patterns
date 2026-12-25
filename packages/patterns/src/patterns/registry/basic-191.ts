import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { molecularLatticeDiagram } from '../molecular-lattice-diagram.js';
import { isoContourPlot } from '../iso-contour-plot.js';
import { phaseDiagramRegions } from '../phase-diagram-regions.js';
import { vectorFieldQuiver } from '../vector-field-quiver.js';
import { bohrOrbitalShells } from '../bohr-orbital-shells.js';
import { crystallographicNet } from '../crystallographic-net.js';
import { schematicCircuitGraph } from '../schematic-circuit-graph.js';
import { feynmanVertexLines } from '../feynman-vertex-lines.js';
import { ballAndStickModel } from '../ball-and-stick-model.js';
import { energyLevelDiagram } from '../energy-level-diagram.js';
import { isosurfaceBands } from '../isosurface-bands.js';
import { nodeEdgeGraph } from '../node-edge-graph.js';

// Batch 191 — science-diagrams +12 (static) (epic pgen#2960)
export const basic191: PatternGenerator[] = [
  molecularLatticeDiagram,
  isoContourPlot,
  phaseDiagramRegions,
  vectorFieldQuiver,
  bohrOrbitalShells,
  crystallographicNet,
  schematicCircuitGraph,
  feynmanVertexLines,
  ballAndStickModel,
  energyLevelDiagram,
  isosurfaceBands,
  nodeEdgeGraph,
];
