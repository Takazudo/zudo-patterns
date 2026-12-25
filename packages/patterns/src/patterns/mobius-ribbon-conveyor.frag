// =============================================================================
//   mobius-ribbon-conveyor — one-sided half-twist with a 4pi palette rail
// =============================================================================
// Standard runtime chunks provide u_resolution, paletteRGB, u_modActive,
// outColor, and patternFragCoord(). Motion is resolved by the host; this file
// deliberately has no clock uniform or time integration.

uniform float u_ribbonWidth;
uniform float u_twistDepth;
uniform float u_perspective;
uniform float u_conveyorPhase;
uniform float u_sampleCount;
uniform vec2 u_logicalResolution;
uniform vec2 u_logicalOffset;

const int MBC_MAX_SAMPLES = 96;
const float MBC_PI = 3.14159265358979323846;
const float MBC_TWO_PI = 6.28318530717958647692;
const float MBC_FOUR_PI = 12.56637061435917295384;

vec3 mbcSurfacePoint(float u, float v) {
  float halfAngle = u * 0.5;
  float radial = 0.68 + v * cos(halfAngle);
  return vec3(
    radial * cos(u),
    radial * sin(u),
    v * sin(halfAngle) * u_twistDepth
  );
}

// xy is projected position; z retains painter depth for material shading.
vec3 mbcProject(vec3 point) {
  float yaw = -0.31;
  float cy = cos(yaw);
  float sy = sin(yaw);
  float yawX = point.x * cy - point.y * sy;
  float yawY = point.x * sy + point.y * cy;
  float pitch = 0.92;
  float cp = cos(pitch);
  float sp = sin(pitch);
  float screenY = yawY * cp - point.z * sp;
  float depth = yawY * sp + point.z * cp;
  float scale = 1.0 / max(0.52, 1.15 - depth * u_perspective * 0.52);
  return vec3(yawX * scale, screenY * scale, depth);
}

float mbcCanonicalPhase(float phase) {
  float wrapped = mod(phase + MBC_TWO_PI, MBC_FOUR_PI);
  if (wrapped < 0.0) wrapped += MBC_FOUR_PI;
  return wrapped - MBC_TWO_PI;
}

int mbcForegroundBucket(float indexValue) {
  float wrapped = mod(mod(floor(indexValue), 7.0) + 7.0, 7.0);
  return 1 + int(wrapped);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 logicalFragCoord = fragCoord - u_logicalOffset;
  float minDim = max(1.0, min(u_logicalResolution.x, u_logicalResolution.y));
  vec2 point = (logicalFragCoord - u_logicalResolution * 0.5) / (minDim * 0.57);
  float halfWidth = u_ribbonWidth * 0.5;
  int sampleCount = clamp(int(floor(u_sampleCount + 0.5)), 24, MBC_MAX_SAMPLES);

  float bestDistance = 10000.0;
  float bestU = 0.0;
  float bestV = 0.0;
  float bestDepth = -1.0;

  // Each bounded sample is a projected transverse cross-section. Their union
  // is the analytic band, not a flat screen-space ribbon or looping rectangle.
  for (int sampleIndex = 0; sampleIndex < MBC_MAX_SAMPLES; sampleIndex++) {
    if (sampleIndex >= sampleCount) break;
    float u = MBC_TWO_PI * (float(sampleIndex) + 0.5) / float(sampleCount);
    vec3 a = mbcProject(mbcSurfacePoint(u, -halfWidth));
    vec3 b = mbcProject(mbcSurfacePoint(u, halfWidth));
    vec2 ab = b.xy - a.xy;
    float transverse = clamp(
      dot(point - a.xy, ab) / max(1e-8, dot(ab, ab)),
      0.0,
      1.0
    );
    vec2 closest = mix(a.xy, b.xy, transverse);
    float distanceToSection = length(point - closest);
    if (distanceToSection < bestDistance) {
      bestDistance = distanceToSection;
      bestU = u;
      bestV = mix(-1.0, 1.0, transverse);
      bestDepth = mix(a.z, b.z, transverse);
    }
  }

  float pixel = 1.5 / minDim;
  float sectionRadius = MBC_PI * 0.68 / float(sampleCount) * 0.82;
  float coverage = 1.0 - smoothstep(sectionRadius, sectionRadius + pixel, bestDistance);
  // The host carrier has a 2pi period; one 2x mapping restores the physical
  // 4pi double-cover phase used by the one-sided conveyor rail.
  float phase = mbcCanonicalPhase(u_conveyorPhase * 2.0);

  // sin((u-phase)/2) is the double-cover orientation coordinate. Advancing
  // phase by 2pi reverses the rail across the strip; 4pi restores it exactly.
  float stripeCenter = 0.58 * sin((bestU - phase) * 0.5);
  float stripeDistance = abs(bestV - stripeCenter);
  float baseIndex = (bestV + 1.0) * 3.5 + bestU / MBC_PI;
  float railIndex = (bestU - phase) / MBC_TWO_PI * 7.0 + 3.0;
  int bucket = stripeDistance < 0.19
    ? mbcForegroundBucket(railIndex)
    : mbcForegroundBucket(baseIndex);
  float alpha = stripeDistance < 0.19
    ? 0.98
    : 0.7 + clamp(bestDepth * 0.14 + 0.1, 0.0, 0.2);

  vec3 surfaceColor;
  if (u_modActive == 0.0) {
    surfaceColor = mix(paletteRGB(0), paletteRGB(bucket), alpha);
  } else {
    surfaceColor = mix(paletteRGB(0), paletteRGB(bucket), alpha);
  }
  vec3 rgb = mix(paletteRGB(0), surfaceColor, coverage);
  outColor = vec4(rgb, 1.0);
}
