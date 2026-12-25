// =============================================================================
//   flip-dot-ripple-wall — hinged plates carrying a radial mechanical wave
// =============================================================================
// Host-resolved u_flipPhase is the only motion input. Standard shader chunks
// provide patternFragCoord(), paletteRGB(), u_resolution, and u_modActive.

uniform float u_dotPitch;
uniform float u_hingeDepth;
uniform float u_waveWidth;
uniform float u_flipPhase;

const float FDRW_PI = 3.14159265358979323846;
const float FDRW_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 q = (fragCoord - u_resolution * 0.5) / max(u_dotPitch, 0.001);
  vec2 cell = floor(q + 0.5);
  vec2 local = q - cell;

  float phaseTurns = mod(u_flipPhase, FDRW_TWO_PI) / FDRW_TWO_PI;
  float radialCell = length(cell);
  float waveCoordinate = radialCell * 0.21 - phaseTurns;
  float waveDistance = abs(fract(waveCoordinate + 0.5) - 0.5);
  float flipAmount = 1.0 - smoothstep(
    u_waveWidth * 0.18,
    u_waveWidth,
    waveDistance
  );
  float hingeAngle = FDRW_PI * flipAmount;
  float faceNormal = cos(hingeAngle);
  float hingeTravel = sin(hingeAngle);
  float projectedHeight = 0.38 * (0.065 + abs(faceNormal) * 0.935);
  vec2 faceLocal = vec2(
    local.x,
    local.y - hingeTravel * u_hingeDepth * 0.075
  );

  vec3 wall = paletteRGB(0);
  vec3 cavity = paletteRGB(1);
  vec3 rgb = wall;
  float cavityDistance = length(local);
  float cavityMask = step(cavityDistance, 0.435);
  float cavityShade = 0.64 + 0.2 * (1.0 - cavityDistance / 0.435);
  rgb = mix(rgb, mix(wall, cavity, cavityShade), cavityMask);

  float ellipseX = faceLocal.x / 0.38;
  float ellipseY = faceLocal.y / max(projectedHeight, 0.001);
  float ellipse = ellipseX * ellipseX + ellipseY * ellipseY;
  float faceMask;
  if (u_modActive == 0.0) {
    faceMask = step(ellipse, 1.0);
  } else {
    float aa = 1.5 / max(u_dotPitch, 1.0);
    faceMask = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, ellipse);
  }
  bool reverseFace = faceNormal < 0.0;
  vec3 faceColor = reverseFace ? paletteRGB(5) : paletteRGB(2);
  float faceShade = 0.58
    + abs(faceNormal) * 0.38
    - hingeTravel * u_hingeDepth * 0.08;
  rgb = mix(rgb, mix(cavity, faceColor, faceShade), faceMask);

  float edgeOn = 1.0 - step(0.2, abs(faceNormal));
  float rim = edgeOn
    * step(abs(faceLocal.y), 0.038)
    * step(abs(local.x), 0.4);
  float leftPin = step(length(local - vec2(-0.405, 0.0)), 0.038);
  float rightPin = step(length(local - vec2(0.405, 0.0)), 0.038);
  float hardwareMask = clamp(rim + leftPin + rightPin, 0.0, 1.0);
  rgb = mix(rgb, paletteRGB(4), hardwareMask);

  outColor = vec4(rgb, 1.0);
}
