import type { Color } from '../../src/utils/color'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { separateRgb } from '../../src/utils/color'
import { dyePalettes, getDyeMixIndex, mixDyeRgb } from '../../src/utils/color/dyeMix'

const palette = dyePalettes.bedrock
const names = Object.keys(palette) as Color[]
const dyes = names.map((name) => palette[name])
// Bedrock 1.26.70.3 stores normalized float32 beam channels. For the calculator's
// RGB bytes, multiply by 255 in single precision and truncate.
const unit = (byte: number) => Math.fround(byte / 255)
const mix = (previous: number, dye: number) => Math.fround(previous + dye) * 0.5
const display = (value: number) => Math.trunc(Math.fround(value * 255))
const glass = dyes.map((rgb) => separateRgb(rgb).map(unit))
const first = names.map((name, i) => (name === 'white' ? [1, 1, 1] : glass[i]))

function replay(stack: Color[]) {
  let beam = first[names.indexOf(stack[0])]
  for (const name of stack.slice(1)) {
    const dye = glass[names.indexOf(name)]
    beam = beam.map((value, axis) => mix(value, dye[axis]))
  }
  return beam.reduce((rgb, value) => rgb * 256 + display(value), 0)
}

// In normalized units, dye conversion and each midpoint round by at most 2^-25.
// Halving the previous error at each layer bounds the total by 3 * 2^-25.
// After scaling to bytes and rounding the product, the error is still below 2^-15.
const suffixLength = 15
assert.ok(255 * 3 * 2 ** -25 + 2 ** -17 < 2 ** -suffixLength)

// Through 15 layers, any nonintegral exact byte is at least 2^-14 from an integer.
// An exactly integral midpoint requires an integral predecessor. Check by induction
// that its native value is at least unit(byte), so flooring never loses that byte.
for (let byte = 0; byte <= 255; byte++) {
  assert.equal(display(unit(byte)), byte)
  for (let dye = byte % 2; dye <= 255; dye += 2) {
    assert.ok(mix(unit(byte), unit(dye)) >= unit((byte + dye) / 2))
  }
}

function possibleExtraColors(depths: Uint8Array) {
  // For a longer stack, move the entire display error back through the last 15
  // midpoints. This perturbs the exact prefix by less than one byte per channel.
  // Its floor is still in 0..255 (the darkest dye channel is 22). Starting from
  // every RGB byte triple therefore covers every possible result of that suffix.
  // Integer mixing commutes with flooring. Once inside the integer gamut a path
  // stays there, so only propagate colors outside it.
  let possible = new Uint8Array(depths.length).fill(1)
  for (let layer = 0; layer < suffixLength; layer++) {
    const next = new Uint8Array(depths.length)
    for (let rgb = 0; rgb < depths.length; rgb++) {
      if (possible[rgb] && !depths[rgb]) {
        for (const dye of dyes) next[mixDyeRgb(rgb, dye)] = 1
      }
    }
    possible = next
  }
  return possible
}

// Nonnegative float32 bit patterns are ordered. Binary search gives the exact
// half-open preimage of a channel interval, including round-to-even boundaries.
const floats = new Float32Array(1)
const bits = new Uint32Array(floats.buffer)
function fromBits(value: number) {
  bits[0] = value
  return floats[0]
}
function toBits(value: number) {
  floats[0] = value
  return bits[0]
}
const end = toBits(1) + 1
function firstInput(test: (value: number) => boolean) {
  let low = 0
  let high = end
  while (low < high) {
    const mid = (low + high) >>> 1
    if (test(fromBits(mid))) high = mid
    else low = mid + 1
  }
  return low
}

const cuts = Array.from({ length: 257 }, (_, byte) => firstInput((v) => display(v) >= byte))
const seeds = first.map((color) => color.map(toBits))

function shortestFloatStack(rgb: number): Color[] | undefined {
  const box = separateRgb(rgb).flatMap((byte) => [cuts[byte], cuts[byte + 1]])
  const queue: { box: number[]; suffix: Color[] }[] = [{ box, suffix: [] }]
  const seen = new Set([box.join(',')])
  // Undo one glass per breadth-first step. The first box containing a bottom
  // glass gives a shortest stack. An exhausted queue proves the RGB unreachable.
  for (const { box, suffix } of queue) {
    const seed = seeds.findIndex((color) =>
      color.every((channel, axis) => box[2 * axis] <= channel && channel < box[2 * axis + 1]),
    )
    if (seed >= 0) return [names[seed], ...suffix]

    for (const [i, dye] of glass.entries()) {
      const previous = box.map((cut, j) => {
        const threshold = fromBits(cut)
        return firstInput((v) => mix(v, dye[j >> 1]) >= threshold)
      })
      if (previous[0] >= previous[1] || previous[2] >= previous[3] || previous[4] >= previous[5])
        continue
      const key = previous.join(',')
      if (seen.has(key)) continue
      seen.add(key)
      queue.push({ box: previous, suffix: [names[i], ...suffix] })
    }
  }
}

const { depths, sequence } = getDyeMixIndex('bedrock', 0xffffff)
const possible = possibleExtraColors(depths)
const recipes: Record<string, string> = {}
for (let rgb = 0; rgb < depths.length; rgb++) {
  if (depths[rgb] ? depths[rgb] <= suffixLength : !possible[rgb]) continue
  const stack = shortestFloatStack(rgb)
  const hex = `#${rgb.toString(16).padStart(6, '0')}`
  if (depths[rgb]) {
    // The worker can use the ordinary index for these colors, including its chosen witness.
    assert.equal(stack?.length, depths[rgb], hex)
    assert.equal(replay(sequence(rgb)), rgb, hex)
  } else if (stack) {
    assert.equal(replay(stack), rgb, hex)
    recipes[hex] = stack.join(' ')
  }
}

const output = new URL('../../src/tools/beaconColor/bedrockPrecisionRecipes.json', import.meta.url)
writeFileSync(output, `${JSON.stringify(recipes, null, 2)}\n`)
