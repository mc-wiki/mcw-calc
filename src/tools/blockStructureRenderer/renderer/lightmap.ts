// lightmap.fsh
// MAIN THREAD ALGORITHM

import type { ref } from 'vue'
import type { Updater } from './types.ts'
import * as THREE from 'three/webgpu'
import { watch } from 'vue'
import { clamp } from '../compiler/math.ts'
import { VECTOR_ONE, VECTOR_ZERO } from '../const.ts'

export interface LightmapInfo {
  SkyFactor: number
  BlockFactor: number
  NightVisionFactor: number
  DarknessScale: number
  BossOverlayWorldDarkeningFactor: number
  BrightnessFactor: number
  BlockLightTint: THREE.Vector3
  SkyLightColor: THREE.Vector3
  AmbientColor: THREE.Vector3
  NightVisionColor: THREE.Vector3
}

export interface CLightmapInfo {
  brightness: number
}

// Shader ------------------------------------------------------------------------------------------

function getBrightness(level: number) {
  return level / (4.0 - 3.0 * level)
}

function notGamma(color: THREE.Vector3): THREE.Vector3 {
  const maxComponent = Math.max(color.x, color.y, color.z)
  const maxInverted = 1.0 - maxComponent
  const maxScaled = 1.0 - maxInverted * maxInverted * maxInverted * maxInverted
  return color.clone().multiplyScalar(maxScaled / maxComponent)
}

function parabolicMixFactor(level: number) {
  return (2.0 * level - 1.0) * (2.0 * level - 1.0)
}

const VECTOR_BOSS_OVERLAY_MULTIPLIER = new THREE.Vector3(0.7, 0.6, 0.6)

// Preset ------------------------------------------------------------------------------------------

export const OVERWORLD_PRESET: LightmapInfo = {
  AmbientColor: new THREE.Vector3(10 / 255, 10 / 255, 10 / 255),
  BlockFactor: 1.42516,
  BlockLightTint: new THREE.Vector3(1, 0.84705, 0.54902),
  BossOverlayWorldDarkeningFactor: 0,
  BrightnessFactor: 1,
  DarknessScale: 0,
  NightVisionColor: new THREE.Vector3(0.6, 0.6, 0.6),
  NightVisionFactor: 0,
  SkyFactor: 1,
  SkyLightColor: VECTOR_ONE,
}

export class LightmapUpdater implements Updater {
  private blockLightFlicker = 0
  private regenerating = false
  private readonly lightmapInfo: LightmapInfo

  private readonly lightmapArray = new Float32Array(4 * 16 * 16)
  public lightmap = new THREE.DataTexture(
    this.lightmapArray,
    16,
    16,
    THREE.RGBAFormat,
    THREE.FloatType,
  )

  constructor(
    defaultLightmapInfo: Partial<LightmapInfo>,
    private readonly cLightmapInfo: ReturnType<typeof ref<CLightmapInfo>>,
  ) {
    this.lightmapInfo = { ...OVERWORLD_PRESET, ...defaultLightmapInfo }
    this._regenerate()
    watch([cLightmapInfo], () => this._regenerate())
  }

  onTickLoop(_: number) {
    this.blockLightFlicker += (Math.random() - Math.random()) * Math.random() * Math.random() * 0.1
    this.blockLightFlicker *= 0.9
    this._regenerate()
  }

  private _regenerate() {
    // extract
    const lightVal = this.cLightmapInfo.value!
    this.lightmapInfo.BlockFactor = this.blockLightFlicker + 1.4
    this.lightmapInfo.BrightnessFactor = clamp(lightVal.brightness, 0, 100) / 100

    // generate
    const info = this.lightmapInfo
    const nightVisionColor = info.NightVisionColor.clone().multiplyScalar(info.NightVisionFactor)

    for (let skyLevel = 0; skyLevel < 16; skyLevel++) {
      for (let blockLevel = 0; blockLevel < 16; blockLevel++) {
        const blockBrightness = getBrightness(blockLevel / 15) * info.BlockFactor
        const skyBrightness = getBrightness(skyLevel / 15) * info.SkyFactor

        let color = info.AmbientColor.clone().max(nightVisionColor)
        color = color.addScaledVector(info.SkyLightColor, skyBrightness)

        const blockLightColor = info.BlockLightTint.clone().lerp(
          VECTOR_ONE,
          0.9 * parabolicMixFactor(blockLevel / 15),
        )
        color = color.addScaledVector(blockLightColor, blockBrightness)

        color = color.lerp(
          color.clone().multiply(VECTOR_BOSS_OVERLAY_MULTIPLIER),
          info.BossOverlayWorldDarkeningFactor,
        )

        color = color.addScaledVector(VECTOR_ONE, -info.DarknessScale)

        color = color.clamp(VECTOR_ZERO, VECTOR_ONE)

        const notGammaColor = notGamma(color)
        color = color.lerp(notGammaColor, info.BrightnessFactor)

        this.lightmapArray.set([color.x, color.y, color.z, 1], skyLevel * 16 * 4 + blockLevel * 4)
      }
    }
    this.lightmap.needsUpdate = true
  }
}
