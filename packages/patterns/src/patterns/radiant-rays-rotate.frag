// =============================================================================
//   radiant-rays-rotate — tail-less radiant thought rays rotating (animated)
//   Fukidashi family, animated batch #9 (pgen#3235) / epic pgen#3226
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_rotatePhase.
//
//   VISUAL:
//     Each pixel is mapped to an angle about the canvas center, quantized into
//     u_rayCount wedge segments. Within each wedge, the first u_rayDuty fraction
//     is a lit ray (palette-tinted); the rest stays the open base color. A small
//     central core stays base. u_rotatePhase slowly rotates the whole fan.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same polar mapping, the same hard floor() wedge bucketing, and the
//     same duty test — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   radiant-rays-rotate.ts). Listed in the same order as buildUniforms() returns.

// Number of radiant ray wedges (granularity folded JS-side:
// u_rayCount = rayCount * granularity). Higher = more, thinner rays.
uniform float u_rayCount;

// Already-modulated angular rotation offset in ray-segment units
// (resolveModulatedParams ran host-side). Neutral = 0 → static output matching
// CPU generate() at rotatePhase=0. The shader contains NO time math.
uniform float u_rotatePhase;

// Duty cycle — fraction of each wedge that is a lit ray (rest stays open).
uniform float u_rayDuty;

const float RR_TWO_PI = 6.28318530717958647692;
const float RR_CORE_RADIUS = 0.06;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Centered, short edge → 1 unit. Mirrors CPU normalization in generate().
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float px = (fragCoord.x - u_resolution.x * 0.5) / shortEdge;
  float py = (fragCoord.y - u_resolution.y * 0.5) / shortEdge;

  float rm = sqrt(px * px + py * py);
  float angle = atan(py, px);

  // Angular band coordinate in ray-segment units, with rotation applied.
  float ang01 = angle / RR_TWO_PI + 0.5;
  float band = ang01 * u_rayCount + u_rotatePhase;

  float bandFloor = floor(band);
  float frac = band - bandFloor;
  bool lit = frac < u_rayDuty;
  bool inCore = rm < RR_CORE_RADIUS;

  // Ray color cycles through palette[1..7] by wedge index. Hard floor() bucket
  // mirrors the CPU integer math: wedge = ((bandFloor % 7)+7)%7; rayIdx = wedge+1.
  int wedge = int(mod(bandFloor, 7.0));
  wedge = (wedge % 7 + 7) % 7;
  int rayIdx = wedge + 1;
  rayIdx = clamp(rayIdx, 1, PALETTE_SIZE - 1);

  vec3 base = paletteRGB(0);
  vec3 ray = paletteRGB(rayIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard wedge/duty test, must match CPU generate() exactly.
    rgb = (lit && !inCore) ? ray : base;
  } else {
    // Animated branch — soften the ray edges with a smooth duty falloff for a
    // gently glowing fan as it rotates. Core stays open.
    float edge = 1.0 - smoothstep(u_rayDuty - 0.08, u_rayDuty + 0.08, frac);
    float core = smoothstep(RR_CORE_RADIUS - 0.02, RR_CORE_RADIUS + 0.02, rm);
    rgb = mix(base, ray, edge * core);
  }

  outColor = vec4(rgb, 1.0);
}
