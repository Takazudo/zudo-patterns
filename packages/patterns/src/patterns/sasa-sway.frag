// =============================================================================
//   sasa-sway — Japanese bamboo leaves (笹) — radiating short blades rustling
//   (animated)
//   Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_sway (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   cluster nodes, same radiating-blade test, hard in/out (no mix) in the static
//   branch. The animated branch may anti-alias the blade edge.

// Wind sway phase (host-resolved): wobbles each blade's angle.
uniform float u_sway;
// Cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Blade angular half-width at the base (sharpness).
uniform float u_bladeWidth;

const float SS_TWO_PI = 6.28318530717958647692;
const float SS_PI = 3.14159265358979323846;
const int   SS_BLADES = 6;

float ss_hash21(vec2 p) {
  return fract(sin(p.x * 127.1 + p.y * 311.7) * 43758.5453123);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cell = max(u_cellSize, 8.0);
  float reach = cell * 0.46;

  vec2 c = floor(fragCoord / cell);
  float h = ss_hash21(c);
  vec2 node = vec2(
    (c.x + 0.3 + 0.4 * ss_hash21(vec2(c.x + 7.1, c.y))) * cell,
    (c.y + 0.3 + 0.4 * ss_hash21(vec2(c.x, c.y + 5.3))) * cell
  );

  vec2 d = fragCoord - node;
  float dist = length(d);

  // Smallest signed margin across all blades: <0 means inside a blade.
  float bestMargin = 1e9;
  if (dist <= reach && dist > 0.0001) {
    float ang = atan(d.y, d.x);
    float baseRot = h * SS_TWO_PI;
    float taper = 1.0 - dist / reach;
    for (int b = 0; b < SS_BLADES; b++) {
      float fb = float(b);
      float bladeAng = baseRot + (fb / float(SS_BLADES)) * SS_TWO_PI
                       + u_sway * 0.4 * sin(fb * 1.7 + baseRot);
      float da = ang - bladeAng;
      da = da - SS_TWO_PI * floor((da + SS_PI) / SS_TWO_PI);
      float margin = abs(da) - u_bladeWidth * taper;
      bestMargin = min(bestMargin, margin);
    }
  }

  // Blade color bucket: palette[1..7] by cluster hash (mirror CPU).
  int bucket = 1 + int(mod(floor(h * float(PALETTE_SIZE - 1)), float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
  vec3 bladeRgb = paletteRGB(bucket);
  vec3 bgRgb = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard in/out test, must match CPU generate() exactly.
    rgb = (bestMargin < 0.0) ? bladeRgb : bgRgb;
  } else {
    // Animated branch — anti-alias the blade edge for smoother rustling.
    float aa = fwidth(bestMargin) + 1e-4;
    float t = smoothstep(0.0, -aa, bestMargin);
    rgb = mix(bgRgb, bladeRgb, t);
  }

  outColor = vec4(rgb, 1.0);
}
