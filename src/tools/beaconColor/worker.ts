import type { Color } from '@/utils/color'
import type { Edition } from '@/utils/color/dyeMix'
import { deltaE, rgb2lab, separateRgb } from '@/utils/color'
import { dyePalettes, getDyeMixIndex } from '@/utils/color/dyeMix'
import bedrockPrecisionRecipes from './bedrockPrecisionRecipes.json'

export type { Edition } from '@/utils/color/dyeMix'

export interface BeamMatch {
  rgb: number
  deltaE: number
  sequence: Color[]
}

// Additional RGBs reachable by Bedrock's float32 blending, with their shortest stacks.
// Regenerate with pnpm exec tsx scripts/beaconColor/generate.ts.
const precisionRecipes = new Map<number, Color[]>(
  Object.entries(bedrockPrecisionRecipes).map(([hex, stack]) => [
    Number.parseInt(hex.slice(1), 16),
    stack.split(' ') as Color[],
  ]),
)

export function findBeamMatches(edition: Edition, target: number): BeamMatch[] {
  // White glass in the bottom layer takes the bare beam color. Higher white glass uses the palette.
  const bareBeam = edition === 'bedrock' ? 0xffffff : dyePalettes.java.white
  const targetLab = rgb2lab(separateRgb(target))
  const distance = (rgb: number) => deltaE(targetLab, rgb2lab(separateRgb(rgb)))
  const matches: BeamMatch[] = [{ rgb: bareBeam, deltaE: distance(bareBeam), sequence: [] }]
  if (target === bareBeam) return matches

  const { depths, sequence } = getDyeMixIndex(edition, bareBeam)
  const extra = edition === 'bedrock' ? precisionRecipes : undefined
  // Once the target is reached, further layers cannot improve on it.
  const exactDepth = extra?.get(target)?.length ?? (depths[target] || Infinity)
  const bestAtDepth: Pick<BeamMatch, 'rgb' | 'deltaE'>[] = []
  if (Number.isFinite(exactDepth)) bestAtDepth[exactDepth] = { rgb: target, deltaE: 0 }
  function consider(rgb: number, depth: number) {
    if (!depth || depth >= exactDepth) return
    const difference = distance(rgb)
    if (difference < (bestAtDepth[depth]?.deltaE ?? Infinity)) {
      bestAtDepth[depth] = { rgb, deltaE: difference }
    }
  }
  for (let rgb = 0; rgb < depths.length; rgb++) consider(rgb, depths[rgb])
  if (extra) {
    for (const [rgb, stack] of extra) consider(rgb, stack.length)
  }

  for (const best of bestAtDepth) {
    if (best && best.deltaE < matches[matches.length - 1].deltaE) {
      matches.push({ ...best, sequence: extra?.get(best.rgb)?.slice() ?? sequence(best.rgb) })
    }
  }
  return matches
}
