import type { TranslucentLevel, WorkerResponse } from '../compiler/types.ts'
import type { BlockStructure } from '../store/structure.ts'
import type { BlockState, EntityRenderType } from '../store/types.ts'
import type { Range, Renderer } from './types.ts'
import { lerp } from 'three/src/math/MathUtils.js'
import {
  attribute,
  Fn,
  frontFacing,
  NodeType,
  positionLocal,
  select,
  texture,
  uniform,
  varyingProperty,
  vec2,
  vec4,
} from 'three/tsl'
import * as THREE from 'three/webgpu'
import { ref } from 'vue'
import { recover, TransferableGeometry } from '../compiler/types.ts'
import { AIR_STATE } from '../store/structure.ts'
import { TextureManager } from '../store/texture.ts'
import { LightmapUpdater } from './lightmap.ts'
import { interval } from './types.ts'

const TERRAIN_COLOR_NODE = Fn((args: { atlas: THREE.Texture; lightmap: THREE.Texture }) => {
  const texColor = texture(args.atlas, attribute('uv', NodeType.VECTOR2))
  const lightMapColor = texture(args.lightmap, attribute('uv2', NodeType.VECTOR2))
  return texColor.mul(attribute('color', NodeType.VECTOR4).mul(lightMapColor))
})

const LIGHT_DIRECTION_0 = uniform(new THREE.Vector3(0.2, 1.0, -0.7).normalize())
const LIGHT_DIRECTION_1 = uniform(new THREE.Vector3(-0.2, 1.0, 0.7).normalize())

const varyingVertexPerFaceColorBack = varyingProperty('vec4', 'VertexPerFaceColorBack')
const varyingVertexPerFaceColorFront = varyingProperty('vec4', 'VertexPerFaceColorFront')
const varyingLightmapColor = varyingProperty('vec4', 'lightMapColor')

const ENTITY_POSITION_NODE = Fn((args: { lightmap: THREE.Texture }) => {
  const normal = attribute('normal', NodeType.VECTOR3)
  const light = vec2(LIGHT_DIRECTION_0.dot(normal), LIGHT_DIRECTION_1.dot(normal))
  const color = attribute('color', NodeType.VECTOR4)
  const positiveLightVal = light.max(vec2())
  const positiveLightAccum = positiveLightVal.x.add(positiveLightVal.y).mul(0.6).add(0.4).min(1)
  const negativeLightVal = light.negate().max(vec2())
  const negativeLightAccum = negativeLightVal.x.add(negativeLightVal.y).mul(0.6).add(0.4).min(1)
  varyingVertexPerFaceColorFront.assign(vec4(color.rgb.mul(positiveLightAccum), color.a))
  varyingVertexPerFaceColorBack.assign(vec4(color.rgb.mul(negativeLightAccum), color.a))
  varyingLightmapColor.assign(texture(args.lightmap, attribute('uv2', NodeType.VECTOR2)))
  return positionLocal.toVar()
})

const ENTITY_COLOR_NODE = Fn((args: { atlas: THREE.Texture }) => {
  const texColor = texture(args.atlas, attribute('uv', NodeType.VECTOR2))
  const faceVertexColor = select(
    frontFacing,
    varyingVertexPerFaceColorFront,
    varyingVertexPerFaceColorBack,
  )
  return texColor.mul(faceVertexColor).mul(varyingLightmapColor)
})

export class ChunkBlockRenderer implements Renderer {
  private readonly chunks = new Map<number, THREE.Mesh[]>()
  private readonly versions = new Map<number, number>()
  private readonly pendingSet = new Set<number>()

  public readonly pendingSize = ref(0)
  public readonly debugChunkRange = ref(false)
  public readonly sortTime = ref(0)

  private pendingScene: THREE.Scene | null = null
  private readonly solidMaterial: THREE.Material
  private readonly transparentMaterial: THREE.Material
  private readonly translucentMaterial: THREE.Material
  private readonly entitySolidMaterial: THREE.Material
  private readonly entityCutoutMaterial: THREE.Material
  private readonly entityCutoutCullMaterial: THREE.Material
  private readonly entityTranslucentMaterial: THREE.Material

  constructor(
    private readonly worker: Worker,
    private readonly structure: BlockStructure,
    lightmapUpdater: LightmapUpdater,
    textureMgr: TextureManager,
  ) {
    worker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
      if (event.data.type === 'chunk')
        this._onWorkerFinished(event.data.origin, event.data.version, event.data.chunk)
    })
    const lightmap = lightmapUpdater.lightmap
    this.solidMaterial = new THREE.MeshBasicNodeMaterial({
      colorNode: TERRAIN_COLOR_NODE({ atlas: textureMgr.atlas, lightmap }),
      fog: false,
    })
    this.transparentMaterial = new THREE.MeshBasicNodeMaterial({
      colorNode: TERRAIN_COLOR_NODE({ atlas: textureMgr.atlas, lightmap }),
      fog: false,
      alphaTest: 0.1,
    })
    this.translucentMaterial = new THREE.MeshBasicNodeMaterial({
      colorNode: TERRAIN_COLOR_NODE({ atlas: textureMgr.atlas, lightmap }),
      fog: false,
      depthWrite: false,
      transparent: true,
    })
    this.entitySolidMaterial = new THREE.MeshBasicNodeMaterial({
      positionNode: ENTITY_POSITION_NODE({ lightmap }),
      colorNode: ENTITY_COLOR_NODE({ atlas: textureMgr.atlas }),
      fog: false,
    })
    this.entityCutoutMaterial = new THREE.MeshBasicNodeMaterial({
      positionNode: ENTITY_POSITION_NODE({ lightmap }),
      colorNode: ENTITY_COLOR_NODE({ atlas: textureMgr.atlas }),
      side: THREE.DoubleSide,
      fog: false,
      alphaTest: 0.1,
    })
    this.entityCutoutCullMaterial = new THREE.MeshBasicNodeMaterial({
      positionNode: ENTITY_POSITION_NODE({ lightmap }),
      colorNode: ENTITY_COLOR_NODE({ atlas: textureMgr.atlas }),
      fog: false,
      alphaTest: 0.1,
    })
    this.entityTranslucentMaterial = new THREE.MeshBasicNodeMaterial({
      positionNode: ENTITY_POSITION_NODE({ lightmap }),
      colorNode: ENTITY_COLOR_NODE({ atlas: textureMgr.atlas }),
      side: THREE.DoubleSide,
      fog: false,
      depthWrite: false,
      transparent: true,
    })
  }

  _key(origin: THREE.Vector3) {
    return (origin.x >> 4) + ((origin.y >> 4) << 16) + ((origin.z >> 4) << 8)
  }

  _onWorkerFinished(
    origin: THREE.Vector3,
    version: number,
    layers: Record<TranslucentLevel | EntityRenderType, TransferableGeometry>,
  ): void {
    const key = this._key(origin)
    if (this.versions.get(key) !== version || this.chunks.has(key)) return
    if (!this.pendingScene) return

    const pureColorMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(
        origin.x / this.structure.x,
        origin.y / this.structure.y,
        origin.z / this.structure.z,
      ),
      opacity: 0.7,
      transparent: true,
      depthWrite: false,
      fog: false,
    })

    const meshes: THREE.Mesh[] = []
    const _checkPush = (type: TranslucentLevel | EntityRenderType, material: THREE.Material) => {
      if (layers[type]) {
        const mesh = new THREE.Mesh(
          recover(layers[type]),
          this.debugChunkRange.value ? pureColorMaterial : material,
        )
        this.pendingScene!.add(mesh)
        meshes.push(mesh)
      }
    }

    _checkPush('translucent', this.translucentMaterial)
    _checkPush('solid', this.solidMaterial)
    _checkPush('transparent', this.transparentMaterial)
    _checkPush('entity_solid', this.entitySolidMaterial)
    _checkPush('entity_cutout', this.entityCutoutMaterial)
    _checkPush('entity_cutout_cull', this.entityCutoutCullMaterial)
    _checkPush('entity_translucent', this.entityTranslucentMaterial)

    this.chunks.set(key, meshes)
    this.pendingSet.delete(key)
    this.pendingSize.value = this.pendingSet.size
  }

  sortTriangles(camera: THREE.Camera) {
    const timeStart = performance.now()
    ;[...this.chunks.values()]
      .flat()
      .filter((m) => (m.material as any)?.transparent)
      .forEach((m) => this._sortTrianglesBackToFront(m, camera))
    const timeEnd = performance.now()
    this.sortTime.value = lerp(timeEnd - timeStart, this.sortTime.value, 0.75)
  }

  _sortTrianglesBackToFront(mesh: THREE.Mesh, camera: THREE.Camera) {
    const geometry = mesh.geometry
    const posAttr = geometry.attributes.position
    const indexAttr = geometry.getIndex()!

    const _camLocal = new THREE.Vector3()
    const _vA = new THREE.Vector3()
    const _vB = new THREE.Vector3()
    const _vC = new THREE.Vector3()
    const _centroid = new THREE.Vector3()

    // Transform camera position into the mesh's local space
    _camLocal.copy(camera.position)
    mesh.worldToLocal(_camLocal)

    const array = indexAttr.array
    const triCount = array.length / 3
    const triangles = Array.from<any>({ length: triCount })

    for (let i = 0; i < triCount; i++) {
      const i0 = array[i * 3]
      const i1 = array[i * 3 + 1]
      const i2 = array[i * 3 + 2]

      _vA.fromBufferAttribute(posAttr, i0)
      _vB.fromBufferAttribute(posAttr, i1)
      _vC.fromBufferAttribute(posAttr, i2)

      // Squared distance from triangle centroid to camera
      _centroid
        .copy(_vA)
        .add(_vB)
        .add(_vC)
        .multiplyScalar(1 / 3)
      const distSq = _centroid.distanceToSquared(_camLocal)

      triangles[i] = { i0, i1, i2, distSq }
    }

    // Sort descending (farthest first)
    triangles.sort((a, b) => b.distSq - a.distSq)

    // Write sorted indices back to the buffer
    for (let i = 0; i < triCount; i++) {
      const t = triangles[i]
      array[i * 3] = t.i0
      array[i * 3 + 1] = t.i1
      array[i * 3 + 2] = t.i2
    }

    indexAttr.needsUpdate = true
  }

  onDisplayRangeChanged(
    scene: THREE.Scene,
    display: Range,
    update: Range[],
    remove: Range[],
  ): void {
    this.pendingScene = scene

    const recompileRange = [...update, ...remove].map((r) => [
      Math.max(0, r.rangeYMin - 1) >> 4,
      Math.min(this.structure.y, r.rangeYMax + 1) >> 4,
    ])
    const filteredChunks = [...this.chunks.entries()].filter(([key]) =>
      recompileRange.some(([min, max]) => key >> 16 >= min && key >> 16 <= max),
    )
    scene.remove(...filteredChunks.flatMap(([_, v]) => v))
    filteredChunks.forEach(([k]) => this.chunks.delete(k))

    const recompileChunkY = new Set(recompileRange.flatMap(([min, max]) => interval(min, max)))

    for (const y of recompileChunkY) {
      for (let z = 0; z <= this.structure.z >> 4; z++) {
        for (let x = 0; x <= this.structure.x >> 4; x++) {
          const origin = new THREE.Vector3(x << 4, y << 4, z << 4)
          const xLimit = Math.min(2 + this.structure.x - (x << 4), 18)
          const yLimit = Math.min(2 + this.structure.y - (y << 4), 18)
          const zLimit = Math.min(2 + this.structure.z - (z << 4), 18)

          const tensorBlocks: BlockState[][][] = []
          const tensorTints: ([number, number, number, number][] | null)[][][] = []
          const emptyAxis = Array.from<BlockState>({ length: xLimit }).fill(AIR_STATE)
          const emptyPlane = Array.from<BlockState[]>({ length: zLimit }).fill(emptyAxis)
          const emptyAxisT = Array.from<null>({ length: xLimit }).fill(null)
          const emptyPlaneT = Array.from<null[]>({ length: zLimit }).fill(emptyAxisT)

          for (let yNow = -1; yNow < yLimit; yNow++) {
            const ySlice = yNow + origin.y
            if (!display.yInRange(ySlice)) {
              tensorBlocks.push(emptyPlane)
              tensorTints.push(emptyPlaneT)
            } else {
              const layer: BlockState[][] = []
              const layerT: (typeof tensorTints)[number] = []
              for (let zNow = -1; zNow < zLimit; zNow++) {
                const zSlice = zNow + origin.z
                if (zSlice < 0 || zSlice >= this.structure.z) {
                  layer.push(emptyAxis)
                  layerT.push(emptyAxisT)
                } else {
                  const axis: BlockState[] = []
                  const axisT: (typeof layerT)[number] = []
                  const sourceAxis = this.structure.structure[ySlice][zSlice]
                  const sourceAxisT = this.structure.tints[ySlice][zSlice]
                  for (let xNow = -1; xNow < xLimit; xNow++) {
                    const xSlice = xNow + origin.x
                    if (xSlice < 0 || xSlice >= this.structure.x) {
                      axis.push(AIR_STATE)
                      axisT.push(null)
                    } else {
                      axis.push(sourceAxis[xSlice])
                      axisT.push(sourceAxisT[xSlice])
                    }
                  }
                  layer.push(axis)
                  layerT.push(axisT)
                }
              }
              tensorBlocks.push(layer)
              tensorTints.push(layerT)
            }
          }

          const key = this._key(origin)
          const version = (this.versions.get(key) ?? 0) + 1
          this.versions.set(key, version)
          this.pendingSet.add(key)
          this.worker.postMessage({
            type: 'chunk',
            version,
            origin,
            structure: tensorBlocks,
            tints: tensorTints,
          })
        }
      }
    }
    this.pendingSize.value = this.pendingSet.size
  }
}
