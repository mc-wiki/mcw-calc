import type { WorkerLightResponse } from '../compiler/types.ts'
import type { BlockStructure } from '../store/structure.ts'
import type { BlockState } from '../store/types.ts'
import type { Range, Updater } from './types.ts'
import * as THREE from 'three/webgpu'
import { ref, watch } from 'vue'
import { AIR_STATE } from '../store/structure.ts'

export class LightUpdater implements Updater {
  private blockLight: number[][][] = []
  private skyLight: number[][][] = []
  private lightStructure: BlockState[][][] = []

  public readonly computing = ref(false)
  private version = 0
  private resolving: Promise<void> = Promise.resolve()
  private resolveLight: () => void = () => {}

  constructor(
    private readonly updateLight: ReturnType<typeof ref<boolean>>,
    private readonly disableLighting: ReturnType<typeof ref<boolean>>,
    private readonly worker: Worker,
    private readonly structure: BlockStructure,
  ) {
    this.worker.addEventListener('message', (e: MessageEvent<WorkerLightResponse>) => {
      if (e.data.type === 'light') this._onLightUpdate(e.data)
    })

    const xFinal = this.structure.structure[0][0].length + 2
    const zFinal = this.structure.structure[0].length + 2
    const emptyAxis = Array.from<BlockState>({ length: xFinal }).fill(AIR_STATE)
    const emptyPlane = Array.from<BlockState[]>({ length: zFinal }).fill(emptyAxis)
    this.lightStructure.push(emptyPlane)
    this.structure.structure.forEach((plane) => {
      const pushPlane: BlockState[][] = []
      pushPlane.push(emptyAxis)
      plane.forEach((axis) => pushPlane.push([AIR_STATE, ...axis, AIR_STATE]))
      pushPlane.push(emptyAxis)
      this.lightStructure.push(pushPlane)
    })
    this.lightStructure.push(emptyPlane)

    watch([disableLighting], ([val]) =>
      this.worker.postMessage({ type: 'light-toggle', enabled: !val }),
    )
  }

  _onLightUpdate(payload: WorkerLightResponse) {
    if (this.version !== payload.version) return
    if (payload.block) this.blockLight = payload.block
    if (payload.sky) this.skyLight = payload.sky
    this.computing.value = false
    this.resolveLight()
  }

  async getBlockLight(x: number, y: number, z: number) {
    await this.resolving
    if (this.disableLighting.value) return 15
    return this.blockLight[y - 1]?.[z - 1]?.[x - 1] ?? 0
  }

  async getSkyLight(x: number, y: number, z: number) {
    await this.resolving
    if (this.disableLighting.value) return 15
    return this.skyLight[y - 1]?.[z - 1]?.[x - 1] ?? 0
  }

  onDisplayRangeChanged(_: THREE.Scene, display: Range, update: Range[], remove: Range[]): void {
    if (!this.updateLight.value || this.disableLighting.value) return

    const layer = Array.from({ length: this.structure.x - 2 })
      .map((_, i) => Array.from({ length: this.structure.z - 2 }, (_, j) => [i + 1, j + 1]))
      .flat() as [number, number][]
    const ranges = new Set([...update, ...remove].flatMap((r) => r.heights()))
    const lightPos = [...ranges].map((y) => layer.map(([x, z]) => ({ x, y, z }))).flat()
    this.computing.value = true
    this.resolving = new Promise((resolve) => (this.resolveLight = resolve))
    this.version++

    const xFinal = this.structure.structure[0][0].length + 2
    const zFinal = this.structure.structure[0].length + 2
    const emptyAxis = Array.from<BlockState>({ length: xFinal }).fill(AIR_STATE)
    const emptyPlane = Array.from<BlockState[]>({ length: zFinal }).fill(emptyAxis)
    const commitStructure: BlockState[][][] = [...this.lightStructure].map((_, i) =>
      display.yInRange(i - 1) ? this.lightStructure[i] : emptyPlane,
    )

    this.worker.postMessage({
      type: 'light',
      structures: commitStructure,
      update: lightPos,
      version: this.version,
    })
  }
}
