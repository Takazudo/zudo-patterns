// =============================================================================
//   flow-particles — GPU sparse drifting particle field (pgen#2055 batch 2 unification)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, hash, noise2d, fbm, palette) — DO NOT redeclare.
//
//   PARAM MODULATION UNIFICATION (pgen#2055 batch 2)
//
//     The former bespoke `u_timeSec`-driven orbit phase formula:
//       phase = 2π * (u_timeSec / DURATION_SEC) * cycles + h2.x * 2π
//     has been DELETED. Motion now comes from the modulatable `orbitPhase`
//     param — passed here as `u_orbitPhase` — which the host resolves PER
//     FRAME via the param-modulation engine. The shader contains NO time math.
//
//     New formula:
//       phase = u_orbitPhase * cycles + h2.x * 2π
//
//     At u_orbitPhase=0 (neutral): phase = h2.x * 2π — identical to the old
//     timeSec=0 output, preserving the static-fallback appearance.
//
//   Strategy (motion-first, ≤50 ALU/pixel target):
//     Same as before — NxN implicit grid, one particle per cell, test only the
//     containing cell. See original header for full description.

uniform float u_gridDim;       // grid dimension (cells per side)
uniform float u_baseRadius;    // particle disc radius in [0,1] uv units
uniform float u_orbitRadius;   // orbit radius in cell-fraction
// Already-modulated orbit phase (resolveModulatedParams ran host-side).
// Neutral = 0 → particles at initial positions. The shader contains NO time math.
uniform float u_orbitPhase;    // global orbit phase in radians (neutral = 0)
// Anchor jitter spread: anchors range over [0.5-spread/2, 0.5+spread/2] of cell.
// Default 0.5 → [0.25, 0.75] (matching original hardcoded 0.25 + h*0.5).
uniform float u_jitterSpread;  // jitter window [0..1]; default 0.5
// Max cycles: per-particle cycle count = floor(hash * maxCycles) + 1.
// Default 4 → cycles in {1,2,3,4} (matching original hardcoded 4.0).
uniform float u_maxCycles;     // max orbit cycles; default 4

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = fragCoord / u_resolution;

  vec2 cellId = floor(uv * u_gridDim);
  vec2 cellOrigin = cellId / u_gridDim;
  float cellSize = 1.0 / u_gridDim;

  vec2 h = hash22(cellId + vec2(u_seed * 1234.5, u_seed * 5678.9));
  vec2 h2 = hash22(cellId + vec2(u_seed * 9871.2 + 3.7, u_seed * 1597.3 + 11.1));
  float jitterMin = 0.5 - u_jitterSpread * 0.5;
  vec2 anchorUV = cellOrigin + (vec2(jitterMin) + h * u_jitterSpread) * cellSize;
  float cycles = floor(h2.y * u_maxCycles) + 1.0;
  // New formula: phase = u_orbitPhase * cycles + h2.x * 2π
  // At u_orbitPhase=0: phase = h2.x * 2π (same as old timeSec=0). ✓
  float phase = u_orbitPhase * cycles + h2.x * TWO_PI;
  vec2 particleUV = anchorUV + vec2(cos(phase), sin(phase)) * u_orbitRadius * cellSize;
  particleUV = mod(particleUV, 1.0);

  float aspect = u_resolution.x / u_resolution.y;
  vec2 d = (uv - particleUV) * vec2(1.0, 1.0 / aspect);
  float dist = length(d);
  float aa = 1.5 / u_resolution.x;
  float alpha = 1.0 - smoothstep(u_baseRadius - aa, u_baseRadius + aa, dist);

  vec3 bg = paletteRGB(0);
  int colorIdx = int(h.x * 7.0) + 1;
  vec3 fg = paletteRGB(colorIdx);
  outColor = vec4(mix(bg, fg, alpha), 1.0);
}
