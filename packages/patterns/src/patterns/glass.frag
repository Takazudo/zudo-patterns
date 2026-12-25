// =============================================================================
//   glass — GPU port of packages/patterns/src/patterns/glass.ts
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_timeSec, u_seed, u_modActive, u_palette[24], v_uv, outColor
//
//   Pattern-specific uniforms below — bound JS-side by buildUniforms() in
//   glass.ts. See lib/uniforms.glsl + UNIFORMS.md for the contract.
//
//   PARAM MODULATION UNIFICATION (pgen#2054 batch 1)
//
//     This shader was unified from the former animated twin `glass-drift`.
//     The bespoke time math (`circularTimeOffset(timeSec, DURATION_SEC,
//     timeRadius)` injected into the caustic noise, plus `u_timeRadius` /
//     internal `u_timeSec`-driven drift) has been DELETED. Motion now comes
//     entirely from two modulatable offset params — `noiseOffsetX` /
//     `noiseOffsetY` — which the host resolves PER FRAME and passes here as
//     `u_noiseOffsetX` / `u_noiseOffsetY`. A default modulation preset (see
//     glass.ts `defaultModulations`) drives those two offsets with a quadrature
//     LFO-sine pair, reproducing the old circular drift.
//
//     Note: When `u_causticAmount == 0.0` the caustic term is zeroed out,
//     matching the static glass behavior. The GPU static gate `u_modActive == 0.0`
//     does not apply here since glass does not use palette bucketing.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//
//     1. Shape positions / sizes / corner radii: CPU uses seeded PRNG rand().
//        GPU derives each shard's properties from hash21 on (shardIndex, u_seed).
//
//     2. Foreground colour selection: CPU calls shuffleArray + index by i.
//        GPU maps shard i directly to palette[(i % 7) + 1].
//
//     3. Multi-layer blur simulation: CPU draws blurLayers concentric translucent
//        expansions. GPU emulates with a soft SDF falloff.
//
//     4. Top-edge highlight: CPU draws a top-30%-of-shape vertical white gradient.
//        GPU approximates with a localY-derived blend.
//
//     5. Frosted noise: CPU uses (rand() - 0.5) * 15 per cell. GPU uses
//        hash21(fragCoord + u_seed) which is deterministic per pixel.
//
//     6. Slider defaults: CPU runs randomizeDefaults(). GPU reads static
//        defaults via getParam.
//
//     7. Noise function: simplexNoise2D uses hash22 gradient vs CPU GRAD3.
//
//   These deltas are within the issue spec ("visually matching", not
//   "pixel-equal") and are documented here so future readers don't try to
//   debug them as bugs.

uniform float u_shapeCount;       // CPU shapeCount (number of shards to render)
uniform float u_opacity;          // CPU opacity (per-shard alpha)
uniform float u_blurLayers;       // CPU blurLayers (controls halo softness)
uniform float u_blurSpread;       // CPU blurSpread — px per layer (default 3); haloWidth = u_blurSpread * u_blurLayers
uniform float u_causticScale;     // CPU causticScale * granularity (pre-multiplied JS-side; pgen#2096 dropped global zoom)
uniform float u_baseCausticScale; // CPU causticScale (pre-granularity) — anchors the caustic zoom about the canvas center (Granularity Root Point)
uniform float u_causticAmount;    // CPU causticAmount (no granularity); 0 = no caustic
uniform float u_noiseOffsetX;     // Caustic X offset in noise space (already modulated host-side)
uniform float u_noiseOffsetY;     // Caustic Y offset in noise space (already modulated host-side)
uniform float u_baseSize;         // (min(width,height) * shapeSizeFrac) / granularity — pre-computed JS-side
uniform float u_noiseAmount;      // CPU frosted noise amplitude (255-scale); driven by frostAmount param

// CPU mirror: 7 foreground colours (palette indices 1..7).
const int FG_COUNT = 7;

// Maximum shape count loop bound.
const int MAX_SHAPES = 16;

// Signed distance to a rounded rectangle centred at the origin.
float sdRoundedBox(vec2 p, vec2 halfExt, float r) {
  vec2 q = abs(p) - halfExt + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
  // Pixel-space coordinate. patternFragCoord() applies the inverse param
  // transform. Identity-uniform value is exactly `v_uv * u_resolution`.
  vec2 fragCoord = patternFragCoord();

  // 1. Base linear gradient.
  vec3 bg = paletteRGB(0);
  vec3 fg0 = paletteRGB(1);
  vec2 normCoord = fragCoord / u_resolution;
  float gradT = clamp((normCoord.x + normCoord.y) * 0.5, 0.0, 1.0);
  vec3 rgb = mix(bg, fg0, gradT);

  // 2. Translucent rounded-rect shards.
  float haloWidth = u_blurSpread * u_blurLayers;

  int shapeCount = int(u_shapeCount);
  for (int i = 0; i < MAX_SHAPES; i++) {
    if (i >= shapeCount) break;

    vec2 h0 = hash22(vec2(float(i), u_seed * 1234.5));
    vec2 h1 = hash22(vec2(float(i) + 0.5, u_seed * 5678.9));

    float rectW = u_baseSize * (0.5 + h0.x * 1.5);
    float rectH = u_baseSize * (0.5 + h0.y * 1.5);
    float rectX = h1.x * (u_resolution.x - rectW * 0.5) - rectW * 0.25;
    float rectY = h1.y * (u_resolution.y - rectH * 0.5) - rectH * 0.25;
    float cornerR = min(rectW, rectH) * (0.1 + hash21(vec2(float(i), 7.0 + u_seed)) * 0.2);

    vec2 centre = vec2(rectX + rectW * 0.5, rectY + rectH * 0.5);
    vec2 halfExt = vec2(rectW, rectH) * 0.5;
    float d = sdRoundedBox(fragCoord - centre, halfExt, cornerR);

    int colorIdx = (i % FG_COUNT) + 1;
    vec3 shardCol = paletteRGB(colorIdx);

    float inside = 1.0 - smoothstep(-1.0, 0.0, d);
    float halo = (1.0 - smoothstep(0.0, haloWidth, max(d, 0.0))) * (1.0 - inside);

    float alphaInside = u_opacity * 1.5 * inside;
    float alphaHalo = u_opacity * 0.5 * halo;
    float alpha = clamp(alphaInside + alphaHalo, 0.0, 1.0);
    rgb = mix(rgb, shardCol, alpha);

    float localY = (fragCoord.y - rectY) / max(rectH, 1.0);
    float topMix = clamp(1.0 - localY / 0.3, 0.0, 1.0);
    float highlightA = u_opacity * 0.8 * topMix * inside;
    rgb = mix(rgb, vec3(1.0), highlightA);
  }

  // 3. Frosted noise + animated caustic shimmer overlay.
  float frosted = (hash21(fragCoord + vec2(u_seed * 1234.5)) - 0.5) * (u_noiseAmount / 255.0);

  // Noise-space offset — drives the caustic sample point. Motion (when any)
  // comes from the host modulating u_noiseOffsetX/Y per frame; with no
  // modulation both are 0.
  vec2 off = vec2(u_noiseOffsetX, u_noiseOffsetY);
  vec2 seedOffset = vec2(u_seed * 1234.5, u_seed * 5678.9);
  // Anchor the caustic granularity scale about the canvas center (Granularity
  // Root Point): recenter fragCoord by c before the scale, then add back
  // c * u_baseCausticScale. At granularity=1 cn == fragCoord*u_causticScale + …
  // exactly (identity-at-1). Mirrors the CPU twin.
  vec2 cCenter = u_resolution * 0.5;
  vec2 cn = (fragCoord - cCenter) * u_causticScale + cCenter * u_baseCausticScale + seedOffset + off;

  // Caustic: only non-zero when u_causticAmount > 0. When 0 (default static),
  // this term is zeroed out and output matches the pre-epic static glass.
  float caustic = simplexNoise2D(cn) * (u_causticAmount / 255.0);

  vec3 outRgb = clamp(rgb + vec3(frosted + caustic), 0.0, 1.0);

  outColor = vec4(outRgb, 1.0);
}
