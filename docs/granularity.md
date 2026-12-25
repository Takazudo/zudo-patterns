# Granularity

Granularity is the "finer or coarser" control of a pattern. An app also uses it when it draws a pattern larger than shown, to keep the same look.

## Declaring it

A new pattern adds the ready-made slider: key `granularity`, 0.2 to 5, default 1.

```ts
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [/* your controls */, granularityParam()];
```

When one existing slider already is the scale of the picture, that slider can be the granularity control. Put the word in its label, `Tile Size (Granularity)`, and do not set `granularity: true`.

A solid colour or a plain gradient has no scale and needs no granularity.

## Using it

| Kind of pattern | Rule |
|---|---|
| Tiles, lines, grids | `tile = base / granularity` |
| A number of scattered things | `count = Math.floor(base * granularity * granularity)`, with a limit |
| Noise | `scale = base * granularity` |

Use it once. Applying it to both a size and a count of the same thing cancels it or squares it.

## Grow from the centre

The centre of the canvas stays where it is when granularity changes. A plain `x * scale` grows from the top left corner, which looks wrong as soon as the value moves.

- For a loop over a grid, `centeredGridOrigin(width, height, cell)` returns the offset `{ ox, oy }` that puts a grid line on the centre.
- For coordinates that are multiplied, `centeredCoord(x, y, width, height, minDim, baseScale, granularity)` returns `{ wx, wy }`.

Both are in `./setup`. At granularity 1, `centeredCoord` gives the same value as the plain formula. In a shader the same is:

```glsl
float minDim = min(u_resolution.x, u_resolution.y);
vec2 uv = patternFragCoord() / minDim;
vec2 c = 0.5 * u_resolution / minDim;
vec2 p = (uv - c) * u_scale + c * u_baseScale; // u_scale = baseScale * granularity
```

This needs both `u_scale` and `u_baseScale` as uniforms. A pattern that already has a middle, such as a mandala, needs nothing. Fractals and pure scatter have no such point either.

## Large canvases

An app can draw at 2 or 3 times the size and shrink the result. It then calls `withOversampleCompensation()` from `@takazudo/zudo-patterns/oversample`, which changes granularity so that the picture stays the same. For this, every pattern is listed with its law, which depends on what a size is made from:

| Law | When |
|---|---|
| `mul` | Sizes come from the canvas and shrink with granularity, as in `Math.max(width, height) / columns / granularity`, or the count of things rises with it. Most patterns |
| `div` | One centred figure that fills the canvas and gets larger with granularity |
| `none` | Sizes are fixed pixels, or noise is sampled at `x * scale`. The enlarged canvas already shows the same sizes |

Work it out from the code and check it: a 400 pixel canvas at granularity 1 and a 1200 pixel canvas with the law applied for 3 times the size show shapes of the same pixel size.

`getParam()` can then return a value outside the slider's range. Do not limit it again. When a limit is about speed, take `getOversampleScale(options)` into account.
