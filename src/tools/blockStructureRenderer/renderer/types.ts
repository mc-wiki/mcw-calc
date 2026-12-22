import * as THREE from 'three/webgpu'

export class Range {
  constructor(
    readonly rangeYMin: number,
    readonly rangeYMax: number,
  ) {}

  yInRange(y: number) {
    return y >= this.rangeYMin && y <= this.rangeYMax
  }

  heights() {
    return interval(this.rangeYMin, this.rangeYMax)
  }
}

export function interval(min: number, max: number) {
  return Array.from({ length: max - min + 1 }, (_, i) => i + min)
}

export function limitRange(src: Range, min: number, max: number) {
  return new Range(Math.max(min, src.rangeYMin), Math.min(max, src.rangeYMax))
}

export function isSameRange(a: Range, b: Range) {
  return a.rangeYMin === b.rangeYMin && a.rangeYMax === b.rangeYMax
}

export function computeRangeDiff(
  oldRange: Range,
  newRange: Range,
): { update: Range[]; remove: Range[] } {
  const prevRangeVal = [oldRange.rangeYMin, oldRange.rangeYMax]
  const newRangeVal = [newRange.rangeYMin, newRange.rangeYMax]
  if (prevRangeVal[0] === newRangeVal[0] && prevRangeVal[1] === newRangeVal[1])
    return { update: [], remove: [] }

  const isOverlap = prevRangeVal[0] <= newRangeVal[1] && prevRangeVal[1] >= newRangeVal[0]
  if (isOverlap) {
    const prevContainsNow = prevRangeVal[0] <= newRangeVal[0] && prevRangeVal[1] >= newRangeVal[1]
    const nowContainsPrev = newRangeVal[0] <= prevRangeVal[0] && newRangeVal[1] >= prevRangeVal[1]

    const updateRange: Range[] = []
    const removeRange: Range[] = []
    if (prevContainsNow) {
      if (prevRangeVal[0] < newRangeVal[0])
        removeRange.push(new Range(prevRangeVal[0], newRangeVal[0] - 1))
      if (prevRangeVal[1] > newRangeVal[1])
        removeRange.push(new Range(newRangeVal[1] + 1, prevRangeVal[1]))
    } else if (nowContainsPrev) {
      if (newRangeVal[0] < prevRangeVal[0])
        updateRange.push(new Range(newRangeVal[0], prevRangeVal[0] - 1))
      if (newRangeVal[1] > prevRangeVal[1])
        updateRange.push(new Range(prevRangeVal[1] + 1, newRangeVal[1]))
    } else {
      if (prevRangeVal[0] < newRangeVal[0]) {
        removeRange.push(new Range(prevRangeVal[0], newRangeVal[0] - 1))
        updateRange.push(new Range(prevRangeVal[1] + 1, newRangeVal[1]))
      } else {
        removeRange.push(new Range(newRangeVal[1] + 1, prevRangeVal[1]))
        updateRange.push(new Range(newRangeVal[0], prevRangeVal[0] - 1))
      }
    }
    return { update: updateRange, remove: removeRange }
  } else {
    return { update: [newRange], remove: [oldRange] }
  }
}

export interface Updater {
  onTickLoop?: (tick: number) => void
  onDisplayRangeChanged?: (
    scene: THREE.Scene,
    display: Range,
    updates: Range[],
    remove: Range[],
  ) => void
}

export interface Renderer extends Updater {
  onAnimationLoop?: (scene: THREE.Scene) => void
  onResize?: (width: number, height: number) => void
}
