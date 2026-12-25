---
name: extend-families
description: Add the same number of new patterns to every pattern family. Use for "add N patterns to each family" or to grow the whole collection evenly.
argument-hint: <patterns per family, default 5> [static|animated]
---

# Extend every family

This is large: 5 patterns for each of about 40 families are 200 patterns. Say the total before you start. For a fixed number in all, use `draw-pattern-set`. Splitting, review and integration work as described there. This skill says only what is different.

## 1. Plan

- Read the families from the family table in `packages/patterns/src` when you start. Do not use a list from memory.
- For each family, list the patterns it has, then write one line for each new idea: slug, what a person recognizes, the nearest existing pattern, and how it stays different. Crowded families such as stripes, dots and checks need the most care.
- Drop every idea that is only another colour, angle, density or line width.
- Default is static.

## 2. Split

One family is one batch, so its set name is `extend-<family>` and its registry file `registry/extend-<family>-<number>.ts`. A worker takes two or more whole families.

## 3. Draw, review, integrate

Steps 4 to 7 of `draw-pattern-set`. The review looks at each new pattern next to all existing ones of its family, because that is where it can be too similar.
