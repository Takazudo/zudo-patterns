// =============================================================================
//   ctenophore-comb-pulse — directional flashes on fixed comb-row geometry
// =============================================================================
// Standard chunks provide paletteRGB(), patternFragCoord(), u_resolution,
// u_seed, u_modActive, and outColor. Motion is host-resolved u_pulsePhase only.

uniform float u_bodyCount;
uniform float u_combRows;
uniform float u_flashWidth;
uniform float u_pulsePhase;
uniform vec2 u_logicalResolution;
uniform vec2 u_logicalOffset;

const float CTCP_TWO_PI = 6.28318530717958647692;
const int CTCP_MAX_ROWS = 12;

float ctcpPaletteLayoutSeed() {
  vec3 rgb = floor(paletteRGB(1) * 255.0 + 0.5);
  return floor(rgb.r / 16.0) * 256.0
    + floor(rgb.g / 16.0) * 16.0
    + floor(rgb.b / 16.0);
}

float ctcpHash(float bodyIndex, float salt, float layoutSeed) {
  // Shared integer avalanche hash: CPU mirror is ctenophoreBodyHash().
  return hash33(vec3(bodyIndex, salt, layoutSeed)).x;
}

float ctcpCycleDistance(float a, float b) {
  return abs(fract(a - b + 0.5) - 0.5);
}

float ctcpFlashCenter(
  float phaseTurn,
  float rowIndex,
  float rowCount,
  float bodyIndex
) {
  float centeredRow = rowCount <= 1.0
    ? 0.0
    : rowIndex / (rowCount - 1.0) - 0.5;
  return fract(
    0.18
      + phaseTurn
      + centeredRow * 0.14
      + fract(bodyIndex * 0.37) * 0.08
  );
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 logicalFragCoord = fragCoord - u_logicalOffset;
  float bodyCount = max(1.0, floor(u_bodyCount + 0.5));
  float aspect = u_logicalResolution.x / max(1.0, u_logicalResolution.y);
  float columns = max(1.0, ceil(sqrt(bodyCount * aspect)));
  // Both operands are integral-valued floats. Avoid ceil(bodyCount/columns):
  // D3D12 can round an exact quotient such as 21/7 just above 3, creating a
  // phantom fourth row and compressing the three valid rows into 3/4 height.
  float rows = max(1.0, floor((bodyCount + columns - 1.0) / columns));
  float layoutSeed = ctcpPaletteLayoutSeed();
  vec2 cellSize = u_logicalResolution / vec2(columns, rows);
  vec2 cellIndex = floor(logicalFragCoord / cellSize);
  float bodyIndex = cellIndex.y * columns + cellIndex.x;
  bool validBody = cellIndex.x >= 0.0
    && cellIndex.x < columns
    && cellIndex.y >= 0.0
    && cellIndex.y < rows
    && bodyIndex >= 0.0
    && bodyIndex < bodyCount;

  vec3 rgb = paletteRGB(0);
  if (validBody) {
    vec2 local = (
      logicalFragCoord - (cellIndex + vec2(0.5)) * cellSize
    ) / (cellSize * 0.5);
    float radiusX = 0.54 + ctcpHash(bodyIndex, 1.0, layoutSeed) * 0.055;
    float radiusY = 0.78 + ctcpHash(bodyIndex, 2.0, layoutSeed) * 0.075;
    float normalizedY = local.y / radiusY;
    float ellipse = length(vec2(local.x / radiusX, normalizedY));
    float bodyMask = 1.0 - smoothstep(0.97, 1.04, ellipse);

    if (bodyMask > 0.0) {
      float innerHaze = bodyMask * (
        0.18 + 0.11 * clamp(1.0 - ellipse, 0.0, 1.0)
      );
      rgb = mix(paletteRGB(0), paletteRGB(1), innerHaze);
      float rim = (
        1.0 - smoothstep(0.018, 0.072, abs(ellipse - 1.0))
      ) * bodyMask;
      rgb = mix(rgb, paletteRGB(2), rim * 0.62);

      if (abs(normalizedY) <= 1.0) {
        float envelope = sqrt(max(0.0, 1.0 - normalizedY * normalizedY))
          * radiusX;
        float along = (normalizedY + 1.0) * 0.5;
        float localPixelWidth = 2.0 / max(1.0, cellSize.x);
        float rowHalfWidth = max(0.012, localPixelWidth * 0.55);
        float combRows = max(1.0, floor(u_combRows + 0.5));
        float phaseTurn = fract(u_pulsePhase / CTCP_TWO_PI);

        for (int comb = 0; comb < CTCP_MAX_ROWS; comb++) {
          float combIndex = float(comb);
          if (combIndex >= combRows) continue;
          float rowFraction = (combIndex + 0.5) / combRows;
          float rowPosition = -0.82 + rowFraction * 1.64;
          float curveX = rowPosition * envelope;
          float distanceToRow = abs(local.x - curveX);
          float toothCoordinate = along * 13.0 + combIndex * 0.31;
          float toothDistance = abs(fract(toothCoordinate) - 0.5);
          float toothMask = 1.0 - smoothstep(0.28, 0.44, toothDistance);
          float ribMask = (
            1.0 - smoothstep(
              rowHalfWidth,
              rowHalfWidth * 2.2,
              distanceToRow
            )
          ) * bodyMask;
          float plateMask = (
            1.0 - smoothstep(
              rowHalfWidth * 1.1,
              rowHalfWidth * 3.5,
              distanceToRow
            )
          ) * toothMask * bodyMask;
          float flashCenter = ctcpFlashCenter(
            phaseTurn,
            combIndex,
            combRows,
            bodyIndex
          );
          float flash = 1.0 - smoothstep(
            u_flashWidth * 0.45,
            u_flashWidth,
            ctcpCycleDistance(along, flashCenter)
          );

          rgb = mix(rgb, paletteRGB(3), ribMask * 0.44);
          int flashSlot = 4 + int(mod(combIndex + bodyIndex, 2.0));
          rgb = mix(
            rgb,
            paletteRGB(flashSlot),
            plateMask * (0.18 + flash * 0.82)
          );
        }
      }
    }
  }

  // The CPU fallback mirrors the same fixed-body mechanism. u_modActive only
  // selects host presentation; it never introduces a shader-local clock.
  if (u_modActive == 0.0) {
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
