// =============================================================================
//   firefly-drift — wandering glowing fireflies
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2554
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   `hash` provides hash22(); `helpers2` provides curlNoise().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates twinkle smoothing, see §6 authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_wanderPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_wanderPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the static branch holds
//     each firefly at its home position with base brightness — matching the
//     CPU generate() static frame at u_wanderPhase=0. When u_modActive == 1.0
//     the firefly wanders and twinkles smoothly.

// Implicit grid dimension (fireflies per side) after granularity fold.
uniform float u_gridDim;

// Pre-granularity grid dimension. Anchors the granularity zoom of the firefly
// lattice about the canvas center (see "Granularity Root Point" in main()). At
// granularity=1, u_gridDim == u_baseGridDim and the recenter term vanishes
// (identity-at-1). Per-particle scatter + drift are unaffected.
uniform float u_baseGridDim;

// Soft glow radius in [0,1] uv units (of the smaller canvas dimension),
// already divided by granularity JS-side.
uniform float u_glowRadius;

// Max wander offset in [0,1] uv units (of the smaller canvas dimension),
// already divided by granularity JS-side.
uniform float u_wanderAmount;

// Already-modulated global wander phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → fireflies at home position, base brightness. The
// shader contains NO time math.
uniform float u_wanderPhase;

const float FD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  // Normalize to uv, then to an aspect-corrected space where one unit on each
  // axis equals min(width,height) — keeps glows circular at any aspect ratio.
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / u_resolution;
  vec2 aspect = u_resolution / minDim;        // (>=1, >=1)
  vec2 p = uv * aspect;                        // current pixel in min-dim units

  // Glow radius / wander in the same min-dim units.
  float radius = u_glowRadius;
  float wander = u_wanderAmount;

  vec3 bg = paletteRGB(0);
  vec3 acc = vec3(0.0);

  // Cell coordinate of the current pixel within the implicit grid. We scan a
  // 5x5 neighbourhood (±2 cells) so soft glows — which span ~0.5 cell at the
  // default radius and can wander up to ~1 cell further — still register even
  // when their firefly's home cell is two cells away. This avoids edge/corner
  // darkening and keeps GPU coverage close to the CPU "all fireflies" loop.
  // ── Granularity Root Point — anchor the firefly LATTICE about the CENTER ─────
  // Naively gridP = uv*u_gridDim roots the lattice phase at the top-left, so
  // granularity slides the cell nearest the centre. Re-root the cell grid about
  // the canvas centre (per-axis centre = 0.5 in uv): the centered forward map is
  //   gridP = (uv − 0.5)·u_gridDim + 0.5·u_baseGridDim
  // and the matching home inverse is
  //   homeUV = (cell + hPos − 0.5·u_baseGridDim)/u_gridDim + 0.5.
  // MUST mirror the CPU generate() centered home (anchor = 0.5·u_baseGridDim). At
  // granularity=1, u_gridDim == u_baseGridDim → gridP == uv*u_gridDim and homeUV
  // == (cell + hPos)/u_gridDim exactly (identity-at-1). Per-particle scatter +
  // drift are untouched — only the grid origin moves.
  vec2 gridAnchor = vec2(0.5 * u_baseGridDim);
  vec2 gridP = (uv - 0.5) * u_gridDim + gridAnchor;
  vec2 baseCell = floor(gridP);

  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      vec2 cell = baseCell + vec2(float(i), float(j));

      // Per-firefly hashes. Mix u_seed into the cell so the field is seed-stable.
      vec2 seedCell = cell + vec2(u_seed * 1234.5, u_seed * 5678.9);
      vec2 hPos = hash22(seedCell);                 // home position in cell
      vec2 hAttr = hash22(seedCell + vec2(17.3, 4.1)); // (offset, color pick)

      // Home position in uv (centered map — see "Granularity Root Point"), then
      // in min-dim units.
      vec2 homeUV = (cell + hPos - gridAnchor) / u_gridDim + 0.5;
      vec2 home = homeUV * aspect;

      // Per-firefly phase offset for wander + twinkle variety.
      float offset = hAttr.x * FD_TWO_PI;

      // Warm fg color from palette[1..7].
      int colorIdx = int(hAttr.y * 7.0) + 1;
      colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);
      vec3 fg = paletteRGB(colorIdx);

      vec2 pos;
      float bright;

      if (u_modActive == 0.0) {
        // ── Static branch — must match CPU generate() static frame. ──────────
        // u_wanderPhase is 0 here (neutral): firefly sits at home, base bright.
        pos = home;
        bright = 0.45 + 0.55 * (0.5 + 0.5 * sin(offset * 2.0));
      } else {
        // ── Animated branch — smooth wander + twinkle. ───────────────────────
        float ph = u_wanderPhase + offset;
        // Smooth seamless wander: a small Lissajous loop plus a curl-noise
        // nudge for organic drift. cos/sin of a 2pi-periodic phase loops
        // cleanly; the curl term is sampled at a looping phase too.
        float ang1 = ph + hPos.x * FD_TWO_PI;
        float ang2 = ph * 0.5 + hPos.y * FD_TWO_PI;
        vec2 liss = vec2(
          cos(ang1) + cos(ang2) * 0.4,
          sin(ang1) + sin(ang2 * 1.3) * 0.4
        );
        vec2 curl = curlNoise(home * 3.0 + vec2(cos(ph), sin(ph)));
        pos = home + (liss + curl * 0.3) * wander;
        // Twinkle brightness in [0.45, 1.0].
        float tw = 0.5 + 0.5 * sin(ph * 2.0);
        bright = 0.45 + 0.55 * tw;
      }

      // Soft radial glow: gaussian-ish falloff on squared distance.
      vec2 d = p - pos;
      float d2 = dot(d, d);
      float glow = exp(-d2 / (radius * radius) * 4.0) * bright;
      acc += fg * glow;
    }
  }

  // Additive warm glow over the dark field.
  vec3 rgb = min(bg + acc, vec3(1.0));
  outColor = vec4(rgb, 1.0);
}
