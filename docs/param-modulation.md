# Moving a control over time

A modulation moves the value of a slider while an animation plays. The pattern does not know about it: an app works out the value for each frame and passes it in `options.params`. So a still pattern becomes an animated one through a control and a few lines of data.

```
value(t) = limit(centre + depth 1 × source 1(t) + depth 2 × source 2(t) + …, min, max)
```

The centre is the value that the slider has at rest.

```ts
defaultModulations: {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [40],
  },
},
```

- The key and `paramKey` name a slider of the pattern.
- `depths` has one number per source, in the units of the slider. A depth of 2 moves a slider from 0 to 10 by 2 up and down. A negative depth turns the motion around.
- A control has at most 3 sources. They are added up.
- The result is not rounded to `step`.

## Sources

`τ` runs from 0 to 1 during one loop.

| Source | Settings | Value |
|---|---|---|
| `lfo` | `waveform` (`sine`, `triangle`, `sawtooth`, `square`), `rate` from 1 to 16, `phase` from 0 to 1 | −1 to 1 |
| `noise` | `radius` and `scale` from 0.1 to 8, `seed` | −1 to 1, a smooth wander along a circle in a noise field |
| `arEnv` | `attack` and `release` as parts of the loop, together at most 1, a curve for each, `curveAmount` from 0 to 8 | 0 to 1 and back, once per loop |

`rate` is the number of cycles in one loop, always a whole number, so the end meets the start. A sawtooth jumps back at the end of each cycle. The jump is invisible only when `2 × depth` is a whole number of repeats of the picture. For motion in a circle, move two sliders with a sine each and give one of them `phase: 0.25`.

## A control made for motion

Its default is 0 and its range is symmetric, `min === -max`. `getStaticParamKeys()` recognizes that shape and leaves the control at 0 when a seed sets the others. Any other slider keeps the random value of the seed as its centre.

## Granularity

Granularity can move too, but not by default. The whole picture is then drawn again for every frame on the CPU, which is slow. Use it only where the breathing zoom is the point of the pattern.
