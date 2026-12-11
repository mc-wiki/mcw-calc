import type { Color } from '@/utils/color'
import type { Edition } from '@/utils/color/dyeMix'
import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The project runs these with its existing tsx dependency.
import { test } from 'node:test'
import { getDyeMixIndex } from '@/utils/color/dyeMix'
import { colorMap } from '@/utils/color/java'
import bedrockPrecisionRecipes from '../bedrockPrecisionRecipes.json'
import { findBeamMatches } from '../worker'

// Replay each channel independently, preserving fractions until the final color.
function replay(sequence: Color[], edition: Edition = 'java') {
  const [first, ...rest] = sequence
  if (first === undefined) return edition === 'bedrock' ? 0xffffff : colorMap.white
  const palette = { ...colorMap, white: edition === 'bedrock' ? 0xf0f0f0 : colorMap.white }
  const channels = [16, 8, 0].map((shift) => {
    const channel = (glass: Color) => (palette[glass] >> shift) & 0xff
    if (edition === 'bedrock') {
      const start = first === 'white' ? 1 : Math.fround(channel(first) / 255)
      const beam = rest.reduce(
        (previous, glass) => Math.fround(previous + Math.fround(channel(glass) / 255)) * 0.5,
        start,
      )
      return Math.trunc(Math.fround(beam * 255))
    }
    return Math.floor(rest.reduce((beam, glass) => (beam + channel(glass)) / 2, channel(first)))
  })
  return (channels[0] << 16) | (channels[1] << 8) | channels[2]
}

test('finds the best match at each glass count for issue #113', () => {
  const matches = findBeamMatches('java', 0xd8ab7d)
  assert.deepEqual(
    matches.map(({ rgb }) => rgb),
    [0xf9fffe, 0x9d9d97, 0xf8b173, 0xd8a673, 0xd5a97c, 0xd9ab7c, 0xd8ab7d],
  )
  matches.forEach(({ rgb, sequence, deltaE }, depth) => {
    assert.equal(sequence.length, depth)
    assert.equal(replay(sequence), rgb)
    if (depth > 0) assert.ok(deltaE < matches[depth - 1].deltaE)
  })
  assert.equal(matches.at(-1)!.deltaE, 0)
})

test('uses the bare beam color for zero glass in each edition', () => {
  for (const [edition, bare] of [
    ['java', 0xf9fffe],
    ['bedrock', 0xffffff],
  ] as const) {
    assert.deepEqual(findBeamMatches(edition, bare), [{ rgb: bare, deltaE: 0, sequence: [] }])
  }
})

test('counts the first white glass as a layer of pure white in Bedrock', () => {
  const white = findBeamMatches('bedrock', 0xf0f0f0)
  assert.deepEqual(
    white.map(({ rgb, sequence }) => [rgb, sequence.length]),
    [
      [0xffffff, 0],
      [0xf7f7f7, 2],
      [0xf3f3f3, 3],
      [0xf1f1f1, 4],
      [0xf0f0f0, 5],
    ],
  )
  for (const { rgb, sequence } of white) {
    assert.ok(sequence.every((glass) => glass === 'white'))
    assert.equal(replay(sequence, 'bedrock'), rgb)
  }

  for (const [rgb, sequence] of [
    [0xd79692, ['white', 'red']],
    [0xd08f8b, ['red', 'white']],
  ] as const) {
    assert.deepEqual(findBeamMatches('bedrock', rgb).at(-1), { rgb, sequence, deltaE: 0 })
  }
})

test('includes every additional Bedrock float32 color and counts pure white once', () => {
  const { depths } = getDyeMixIndex('bedrock', 0xffffff)
  const extra = Object.entries(bedrockPrecisionRecipes)
  assert.equal(extra.length, 23)
  for (const [hex, stack] of extra) {
    const rgb = Number.parseInt(hex.slice(1), 16)
    assert.equal(depths[rgb], 0)
    assert.equal(replay(stack.split(' ') as Color[], 'bedrock'), rgb)
  }
  let count = extra.length
  for (const depth of depths) {
    if (depth > 0) count++
  }
  assert.equal(depths[0xffffff], 1)
  assert.equal(count, 4_736_317)
})

test('uses float32 colors for exact and closest matches at their minimum glass counts', () => {
  const stack = ['green', 'lime', ...Array.from<Color>({ length: 24 }).fill('orange')]
  assert.deepEqual(findBeamMatches('bedrock', 0xf9801c).at(-1), {
    rgb: 0xf9801c,
    deltaE: 0,
    sequence: stack,
  })
  const approximate = findBeamMatches('bedrock', 0xf97f1b)
  assert.deepEqual(
    approximate.map(({ rgb, sequence }) => [sequence.length, rgb]),
    [
      [0, 0xffffff],
      [1, 0xf9801d],
      [8, 0xf87f1d],
      [9, 0xf87f1c],
      [24, 0xf97f1d],
      [25, 0xf97f1c],
    ],
  )
  for (const { rgb, sequence } of approximate) assert.equal(replay(sequence, 'bedrock'), rgb)
})

test('keeps the shorter integer recipe when a long float32 stack reaches the same RGB', () => {
  const lightGray = Array.from<Color>({ length: 17 }).fill('lightGray')
  assert.equal(replay(['cyan', ...lightGray], 'bedrock'), 0x9c9d97)
  const best = findBeamMatches('bedrock', 0x9c9d97).at(-1)!
  assert.equal(best.deltaE, 0)
  assert.equal(best.sequence.length, 5)
  assert.equal(replay(best.sequence, 'bedrock'), best.rgb)
})

test('skips glass counts that cannot improve an unreachable target', () => {
  const matches = findBeamMatches('java', 0)
  assert.deepEqual(
    matches.map(({ sequence }) => sequence.length),
    [0, 1, 8],
  )
  const best = matches.at(-1)!
  assert.equal(best.rgb, 0x1d1d20)
  assert.equal(replay(best.sequence), best.rgb)
  assert.ok(Math.abs(best.deltaE - 11.099758247457508) < 1e-10)
})

test('reconstructs a shortest stack even at depth 21', () => {
  const best = findBeamMatches('java', 0x6ba1cc).at(-1)!
  assert.equal(best.sequence.length, 21)
  assert.equal(best.deltaE, 0)
  assert.equal(replay(best.sequence), 0x6ba1cc)
})
