// =============================================================================
//   frost-thaw-windows — reversible rounded clearings in branching pane frost
// =============================================================================
//
//   Standard chunks provide patternFragCoord() and paletteRGB().
//   Motion arrives pre-resolved in u_thawPhase; this source does no clock math.
//   The thaw changes a rounded-box boundary. Output alpha remains one, so the
//   clear panes cannot collapse into a whole-frame transparency crossfade.

uniform float u_cellFrequency;
uniform float u_branchDensity;
uniform float u_windowScale;
uniform float u_edgeFeather;
uniform float u_thawPhase;

const float FTW_TWO_PI = 6.28318530717958647692;

float roundedBoxSdf(vec2 p, vec2 halfSize, float radius) {
  vec2 q = abs(p) - halfSize + radius;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  // Raster fragments already arrive at pixel centers; this matches CPU x+0.5.
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge;
  vec2 q = n * u_cellFrequency;
  vec2 cell = floor(q);
  vec2 p = fract(q) - 0.5;
  float cellCode = mod(mod(cell.x * 3.0 + cell.y * 5.0, 7.0) + 7.0, 7.0);
  float cellSeed = cellCode / 7.0;
  float orientation = cellSeed < 0.5 ? -1.0 : 1.0;

  float spineOffset = (cellSeed - 3.0 / 7.0) * 0.15;
  float spineX = spineOffset
    + sin((p.y * (1.15 + cellSeed * 0.22) + cellSeed * 0.31) * FTW_TWO_PI) * 0.045;
  float dx = p.x - spineX;
  float branchBands = 2.4 + u_branchDensity * 4.2;
  float branchWarp = sin((p.y * (2.05 + cellSeed) + cellSeed * 0.73) * FTW_TWO_PI) * 0.045;
  float branchCoordinate = (
    p.y + abs(dx) * (0.54 + cellSeed * 0.34) * orientation + branchWarp
  ) * branchBands + cellSeed * 1.7;
  float spineDistance = abs(dx);
  float branchDistance = abs(fract(branchCoordinate) - 0.5) / branchBands;
  float lineWidth = 0.008 + u_branchDensity * 0.011;
  float lineFeather = 0.004 + u_edgeFeather * 0.03;
  float reach = 0.31 + 0.09 * sin((cellSeed * 5.3 + 0.2) * FTW_TWO_PI);
  float branchReach = 1.0 - smoothstep(reach * 0.62, reach, abs(dx));
  float spineMask = 1.0 - smoothstep(lineWidth, lineWidth + lineFeather, spineDistance);
  float sideVariation = 0.58 + 0.42 * (
    0.5 + 0.5 * sin((p.y * (3.1 + cellSeed) + cellSeed) * FTW_TWO_PI)
  );
  float sideMask = (
    1.0 - smoothstep(lineWidth * 0.7, lineWidth * 0.7 + lineFeather, branchDistance)
  ) * branchReach * sideVariation;
  float branchMask = max(spineMask, sideMask);

  // The host sawtooth traverses one full 2pi phase per metadata loop. Its raw
  // reset subtracts 2pi, so this periodic map stays continuous (and, at the
  // default center, exactly open).
  float phase = fract(u_thawPhase / FTW_TWO_PI) * FTW_TWO_PI;
  float cosineThaw = 0.5 - 0.5 * cos(phase);
  float thaw = clamp(
    cosineThaw + sin(phase) * cosineThaw * (1.0 - cosineThaw) * 0.3,
    0.0,
    1.0
  );
  float opening = sqrt(thaw);
  vec2 halfSize = vec2(u_windowScale * 0.48, u_windowScale * 0.38) * opening;
  float radius = min(min(halfSize.x, halfSize.y), u_windowScale * 0.18 * opening);
  float windowDistance = roundedBoxSdf(p, halfSize, radius);
  float feather = 0.004 + u_edgeFeather * 0.18;
  float openPresence = smoothstep(0.01, 0.16, opening);
  float windowMask = (1.0 - smoothstep(-feather, feather, windowDistance)) * openPresence;
  float boundaryMask = (
    1.0 - smoothstep(feather, feather * 3.0, abs(windowDistance))
  ) * openPresence;
  float clearMask = windowMask * (1.0 - branchMask * 0.08);

  float crystalA = 0.5 + 0.5 * sin(
    q.x * 11.7 + q.y * 15.3 + sin(q.x * 4.3 - q.y * 6.1 + cellSeed * FTW_TWO_PI) * 1.4
  );
  float crystalB = 0.5 + 0.5 * sin(
    q.x * -8.9 + q.y * 12.1 + sin(q.x * 5.7 + q.y * 3.9 - cellSeed * FTW_TWO_PI) * 1.1
  );
  float crystal = crystalA * 0.56 + crystalB * 0.44;
  float frostMix = clamp(0.18 + crystal * 0.44 + branchMask * 0.36, 0.0, 1.0);
  vec3 frost = mix(paletteRGB(1), paletteRGB(2), frostMix);
  frost = mix(frost, paletteRGB(3), branchMask * 0.62);
  frost = mix(frost, paletteRGB(2), boundaryMask * 0.48);

  vec3 glassBase = paletteRGB(0);
  vec3 frostAnchor = paletteRGB(1);
  float glassRipple = 0.075 + 0.025 * sin(q.x * 2.1 + q.y * 1.7);
  vec3 glass = vec3(
    glassBase.r * 0.62 + frostAnchor.r * glassRipple,
    glassBase.g * 0.65 + frostAnchor.g * glassRipple,
    glassBase.b * 0.7 + frostAnchor.b * glassRipple
  );

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = mix(frost, glass, clearMask);
  } else {
    rgb = mix(frost, glass, clearMask);
  }
  outColor = vec4(rgb, 1.0);
}
