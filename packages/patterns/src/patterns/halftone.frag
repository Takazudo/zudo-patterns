// =============================================================================
//   halftone — GPU port of packages/patterns/src/patterns/halftone.ts
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_palette[24], v_uv, outColor
//
//   PARAM MODULATION UNIFICATION (pgen#2055 batch 2)
//
//     This shader was unified from the former animated twin `halftone-pulse`.
//     The bespoke time math (`globalPhase = 2π * u_timeSec / DURATION_SEC` driving
//     a radial sine pulse) has been DELETED. Motion now comes from the modulatable
//     `pulsePhase` param — passed here as `u_pulsePhase` — which the host resolves
//     PER FRAME via the param-modulation engine. The shader contains NO time math.
//
//     New render formula:
//       dotRadius = max(0, baseDotRadius * (1 + u_pulsePhase))
//
//     At u_pulsePhase=0 (neutral): dotRadius = baseDotRadius. When modulated:
//     all dots scale uniformly by (1 + phase).
//
//     NOTE ON VISUAL DIFFERENCE FROM halftone-pulse:
//     The old halftone-pulse used a spatial radial wave: sin(dist*k - phase*speed).
//     The new formulation is a global amplitude modulation (no spatial component).
//     The visual effect is "all dots breathe together" rather than "wave travels
//     outward from center". This is the intended decomposition per spec §9.
//
//   CPU/GPU PARITY:
//     Channel angles, per-channel jitter, and the noise-field offset are
//     resolved once in halftone.ts through the audited _gpu-parity-hash CPU
//     mirror, then passed as uniforms. The dot brightness uses valueNoise()
//     from helpers2.glsl with the same float32 fBm accumulation as fbm2D() in
//     _gpu-parity-noise.ts. Canvas rasterization and derivative AA can still
//     differ at dot edges, but the grid and macroscopic density field agree.
//
//     At or below DENSE_DOT_SPACING_PX both lanes evaluate the same nearest-node
//     dotPixelCoverage() rule. This avoids the rasterizer-dependent subpixel
//     arc coverage seen in the mac-gpu-b fixture (pgen#5718); float precision can
//     still differ between the CPU and GPU.

uniform float u_dotSpacing;        // dot grid spacing in pixels (already /granularity)
uniform float u_maxDotRadius;      // dotSpacing * dotRadiusFrac (was hardcoded 0.45)
uniform float u_noiseScale;        // 0.004 * granularity
uniform float u_noiseOctaves;      // fbm octave count (1–6)
uniform vec3 u_channelAngles;      // hash-derived base angle + per-channel jitter
uniform vec2 u_noiseOffset;        // shared value-noise field origin
uniform float u_numChannels;       // 2 or 3
// Already-modulated motion param (resolveModulatedParams ran host-side).
// u_pulsePhase in [-1, 1]: dotRadius = baseDotRadius * (1 + u_pulsePhase).
// At 0: no modulation (same geometry as the static halftone).
uniform float u_pulsePhase;        // global pulse displacement (neutral = 0)
uniform float u_inkOpacity;        // channel ink opacity (was hardcoded 0.6); driven by inkOpacity param

const int MAX_CHANNELS = 3;
const float PI = 3.14159265358979323846;

// Hand-fitted gain for the legacy near-dense blend, now reachable ONLY for
// spacing in (DENSE_DOT_SPACING_PX, 2]. Its original claim of DPR-stable
// coverage/edge parity did not reproduce (pgen#5718): the sub-1.1px regime it was
// calibrated for is served by dotPixelCoverage() below. Left untouched because
// pgen#5718 scoped its change to the sub-1.1px regime only.
const float NEAR_DENSE_ENERGY_GAIN = 1.3;

// Resolved dot spacing at or below which BOTH lanes switch to dotPixelCoverage()
// (pgen#5718). Must stay in sync with DENSE_DOT_SPACING_PX in halftone.ts.
const float DENSE_DOT_SPACING_PX = 1.1;
// Radius of a disk with the same area as one backing pixel (1 / sqrt(PI)).
const float PIXEL_DISK_RADIUS = 0.5641895835477563;

// Fraction of one backing pixel covered by a dot of `radius` whose centre sits
// `dist` away from the pixel centre — the circle/circle intersection area, with
// the pixel modelled as an equal-area disk.
//
// Exact TS twin: dotPixelCoverage() in halftone.ts. Keep them identical.
//
// This replaces the former hand-fitted dense path (fixed +/-0.25px support times
// PI*r^2/spacing^2 times a 1.3 DENSE_ENERGY_GAIN). That calibration was frozen
// against one device's readback and reproduced neither rasterizer: it confined
// each sub-pixel dot to a crisp ~1px lattice while Canvas2D spreads the same ink
// across the dot's real footprint, which is what made mac-gpu-b diverge by 3.8x
// in coverage and 7.8x in edge density at BOTH DPR 1 and DPR 2. Being an area
// integral rather than a fitted gain, this kernel is energy-exact. It reads no
// screen-space derivative, so the coverage rule does not vary with DPR. The
// dense branch samples one lattice node per channel, truncating each dot at its
// own cell — see renderDenseHalftone() in halftone.ts for why.
float dotPixelCoverage(float dist, float radius) {
  float R = PIXEL_DISK_RADIUS;
  if (radius <= 0.0 || dist >= radius + R) return 0.0;
  if (dist <= abs(R - radius)) {
    float inner = min(radius, R);
    return PI * inner * inner;
  }
  float d2 = dist * dist;
  float r2 = radius * radius;
  float bigR2 = R * R;
  float lens = r2 * acos(clamp((d2 + r2 - bigR2) / (2.0 * dist * radius), -1.0, 1.0))
    + bigR2 * acos(clamp((d2 + bigR2 - r2) / (2.0 * dist * R), -1.0, 1.0))
    - 0.5 * sqrt(max(
      0.0,
      (-dist + radius + R) * (dist + radius - R) * (dist - radius + R) * (dist + radius + R)
    ));
  return max(0.0, lens);
}

// Canvas position of a lattice cell, for the channel rotated by (cosA, sinA).
vec2 nodeCanvasFor(vec2 cell, vec2 center, float cosA, float sinA) {
  vec2 nodeLocal = cell * u_dotSpacing;
  return center + vec2(
    nodeLocal.x * cosA - nodeLocal.y * sinA,
    nodeLocal.x * sinA + nodeLocal.y * cosA
  );
}

// Value-noise fBm — exact GLSL twin of fbm2D() in _gpu-parity-noise.ts.
float fbmVN(vec2 p, int oct) {
  float sum = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    sum += amp * valueNoise(p * freq);
    freq *= 2.0;
    amp *= 0.5;
  }
  return sum;
}

// Dot radius at a lattice node. Exact twin of dotRadiusAtNode() in halftone.ts.
//
// `octaves` / `noiseNormalizer` are passed in rather than derived here so that
// deriving them does not re-run an int clamp and an exp2 (a transcendental) per
// call. They depend only on uniforms, so main() hoists them.
float dotRadiusAtNode(vec2 nodeCanvas, int octaves, float noiseNormalizer) {
  vec2 nPos = nodeCanvas * u_noiseScale + u_noiseOffset;
  float brightness = fbmVN(nPos, octaves) / noiseNormalizer;
  // Global pulse modulation. At u_pulsePhase=0: dotRadius = baseDotRadius.
  // Same formula as CPU generate(): dotRadius = baseDotRadius * (1 + pulsePhase).
  return max(0.0, u_maxDotRadius * brightness * (1.0 + u_pulsePhase));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 center = u_resolution * 0.5;
  vec3 bg = paletteRGB(0);
  vec3 accum = bg;

  bool hasCropWindow = u_paramCrop.x != 0.0 || u_paramCrop.y != 0.0
    || u_paramCrop.z != 1.0 || u_paramCrop.w != 1.0;
  // The hard 0.3px cutoff below exists to keep the uncropped ~1px parity
  // fixture from turning sub-threshold radii into a regular AA fringe. A crop
  // can isolate a low-noise region where every radius falls below that cutoff,
  // leaving an exactly solid slice (pgen#4834). Canvas2D has no analytical crop
  // window, so only this GPU crop path can reconstruct the selected region's
  // subpixel disk energy. Normal/uncropped GPU rendering retains the CPU
  // cutoff. Below DENSE_DOT_SPACING_PX the reconstruction is dotPixelCoverage()
  // like everything else, so it is now the dot's real area rather than a
  // separately calibrated term.
  bool reconstructSubthresholdCrop = hasCropWindow && u_dotSpacing < 2.0;

  // Uniform-derived values are shared by every channel.
  int octaves = clamp(int(u_noiseOctaves), 1, 6);
  float noiseNormalizer = 1.0 - exp2(-float(octaves));
  int numChannels = int(u_numChannels);
  for (int ch = 0; ch < MAX_CHANNELS; ch++) {
    if (ch >= numChannels) break;

    float angle = u_channelAngles[ch];
    float cosA = cos(angle);
    float sinA = sin(angle);

    vec2 rel = fragCoord - center;
    vec2 local;
    local.x = rel.x * cosA + rel.y * sinA;
    local.y = -rel.x * sinA + rel.y * cosA;

    vec2 cellF = local / u_dotSpacing;
    float alpha = 0.0;
    if (u_dotSpacing <= DENSE_DOT_SPACING_PX) {
      // Dense path (pgen#5718): take the analytic pixel coverage of the dot in THIS
      // fragment's own cell — the same single-node rule renderDenseHalftone()
      // applies.
      //
      // The distance is measured in LOCAL space. The channel rotation is
      // orthonormal, so |fragCoord - nodeCanvas| == |local - cell * spacing|
      // exactly, and computing it here costs one subtract instead of a rotation.
      // GLSL round() leaves half-way ties to the driver; match Math.round().
      vec2 cell = floor(cellF + 0.5);
      vec2 delta = (cellF - cell) * u_dotSpacing;
      vec2 nodeCanvas = nodeCanvasFor(cell, center, cosA, sinA);
      float dotRadius = dotRadiusAtNode(nodeCanvas, octaves, noiseNormalizer);
      // Canvas2D omits sub-threshold dots entirely; match that cutoff except on
      // the crop path, which has no CPU counterpart to match.
      if (dotRadius > 0.3 || (reconstructSubthresholdCrop && dotRadius > 0.0)) {
        alpha = clamp(dotPixelCoverage(length(delta), dotRadius), 0.0, 1.0);
      }
    } else {
      vec2 cell = round(cellF);
      vec2 nodeCanvas = nodeCanvasFor(cell, center, cosA, sinA);
      float dotRadius = dotRadiusAtNode(nodeCanvas, octaves, noiseNormalizer);
      // Canvas2D omits sub-threshold dots entirely. Without this branch, fwidth
      // gives even near-zero radii a visible one-pixel fringe.
      if (dotRadius > 0.3 || (reconstructSubthresholdCrop && dotRadius > 0.0)) {
        float fragDist = length(fragCoord - nodeCanvas);
        float edge = fwidth(fragDist);
        float analyticAlpha = 1.0 - smoothstep(
          dotRadius - edge,
          dotRadius + edge,
          fragDist
        );
        // Legacy near-dense blend, retained verbatim for spacing in
        // (DENSE_DOT_SPACING_PX, 2]: pgen#5718 deliberately changed only the
        // sub-DENSE_DOT_SPACING_PX regime, so this band keeps the hand-fitted
        // term it shipped with. It is unreached at spacing >= 2 (denseLattice
        // is 0 there, e.g. mac-gpu-a's ~6.8px), which is why every non-dense
        // fixture stays byte-stable across this change.
        float fixedSupportAlpha = 1.0 - smoothstep(
          dotRadius - 0.25,
          dotRadius + 0.25,
          fragDist
        );
        float areaAlpha = clamp(
          PI * dotRadius * dotRadius / (u_dotSpacing * u_dotSpacing),
          0.0,
          1.0
        );
        float compensatedAreaAlpha = clamp(
          fixedSupportAlpha * areaAlpha * NEAR_DENSE_ENERGY_GAIN,
          0.0,
          1.0
        );
        float denseLattice = 1.0 - smoothstep(1.0, 2.0, u_dotSpacing);
        alpha = mix(analyticAlpha, compensatedAreaAlpha, denseLattice);
      }
    }

    if (alpha > 0.0) {
      vec3 fg = paletteRGB(ch + 1);
      float dotAlpha = alpha * u_inkOpacity;
      accum = mix(accum, fg, dotAlpha);
    }
  }

  outColor = vec4(accum, 1.0);
}
