// MAIN THREAD ALGORITHM

import type { ref } from 'vue'
import type { BlockStructure } from '../store/structure.ts'
import type { Range, Renderer } from './types.ts'
import * as THREE from 'three/webgpu'
import { limitRange } from './types.ts'
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js'

const INVISIBLE_BLOCK_COLOR = {
  air: new THREE.Color(0.5, 0.5, 1),
  structure_void: new THREE.Color(1, 0.75, 0.75),
  barrier: new THREE.Color(1, 0, 0),
  light: new THREE.Color(1, 1, 0),
} as Record<string, THREE.Color>

const INVISIBLE_BLOCK_SIZE = {
  air: 0.2,
  structure_void: 0.1,
  barrier: 0.1,
  light: 0.1,
} as Record<string, number>

const VALID_INVISIBLE_BLOCKS = Object.keys(INVISIBLE_BLOCK_SIZE)

const INDICES_ORDER = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7]

export class InvisibleBlockRenderer implements Renderer {
  private readonly yInvisibleObjects: Set<THREE.Mesh>[]

  constructor(
    readonly displayInvisible: ReturnType<typeof ref<boolean>>,
    private readonly structure: BlockStructure,
  ) {
    this.yInvisibleObjects = Array.from({ length: structure.y }).map(() => new Set())
  }

  onDisplayRangeChanged(scene: THREE.Scene, _: Range, update: Range[], remove: Range[]): void {
    if (!this.displayInvisible.value) {
      this.yInvisibleObjects.forEach((obj) => {
        obj.forEach((o) => scene.remove(o))
        obj.clear()
      })
      return
    }

    const updateY = new Set(update.flatMap((r) => limitRange(r, 0, this.structure.y - 1).heights()))
    const removeY = new Set(remove.flatMap((r) => limitRange(r, 0, this.structure.y - 1).heights()))
    ;[...removeY]
      .map((i) => this.yInvisibleObjects[i])
      .forEach((obj) => {
        obj.forEach((o) => scene.remove(o))
        obj.clear()
      })

    for (const y of updateY) {
      const geometries: Map<string, [number, number, number][]> = new Map()
      const layer = this.structure.structure[y]
      for (let z = 0; z < layer.length; z++) {
        const column = layer[z]
        for (let x = 0; x < column.length; x++) {
          const blockName = column[x].name
          if (!VALID_INVISIBLE_BLOCKS.includes(blockName)) continue
          if (!geometries.has(blockName)) geometries.set(blockName, [])
          geometries.get(blockName)?.push([x, y, z])
        }
      }

      geometries.forEach((coords, name) => {
        const material = new THREE.Line2NodeMaterial({
          color: INVISIBLE_BLOCK_COLOR[name],
          linewidth: 2.5,
        })
        const hSize = INVISIBLE_BLOCK_SIZE[name] / 2
        const positions: number[] = []
        coords.forEach(([x, y, z]) => {
          const hx = x + 0.5
          const hy = y + 0.5
          const hz = z + 0.5
          // prettier-ignore
          const pos = [
            [hx - hSize, hy - hSize, hz + hSize],
            [hx + hSize, hy - hSize, hz + hSize],
            [hx + hSize, hy + hSize, hz + hSize],
            [hx - hSize, hy + hSize, hz + hSize],
            [hx - hSize, hy - hSize, hz - hSize],
            [hx + hSize, hy - hSize, hz - hSize],
            [hx + hSize, hy + hSize, hz - hSize],
            [hx - hSize, hy + hSize, hz - hSize],
          ]
          positions.push(...INDICES_ORDER.flatMap((i) => pos[i]))
        })
        const geometry = new LineSegmentsGeometry()
        geometry.setPositions(positions)
        const mesh = new THREE.Mesh(geometry, material)
        scene.add(mesh)
        this.yInvisibleObjects[y].add(mesh)
      })
    }
  }
}
