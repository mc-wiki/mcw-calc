import type {
  BlockState,
  CubeDefinition,
  DirectionName,
  EntityRenderType,
  HardcodedModelDefinition,
  NumberProvider,
  PartDefinition,
  PartPose,
  SimplifiedCubeDefinition,
} from '../store/types.ts'
import type { FastMergeGeometry } from './structure.ts'
import type { TextureRange } from './types.ts'
import { lerp } from 'three/src/math/MathUtils.js'
import * as THREE from 'three/webgpu'
import { BlockModelLighter, unpackToShader } from './ao.ts'
import { conditionMatch } from './block.ts'
import { DIRECTION_REVERSE, DIRECTION_VEC, moveTowards, Y_DIRECTION_PERMUTATION } from './math.ts'
import { queryBlock, queryTexture } from './worker.ts'

// entity.vsh
export const ENTITY_ATTRIBUTES_MAP = {
  position: 3,
  color: 4,
  uv: 2,
  // uv1: 2, no overlay
  uv2: 2,
  normal: 3,
}

const FACES = ['up', 'down', 'south', 'west', 'north', 'east'] as const

type PositionVertex = [number, number, number]
type Vertex = [number, number, number, number, number] // x, y, z, u, v
type BakedFace = [Vertex, Vertex, Vertex, Vertex, THREE.Vector3] //

interface BakedPart {
  faces?: BakedFace[]
  children?: BakedPart[]
  pose: PartPose[]
}

interface Pose {
  pose: THREE.Matrix4
  normal: THREE.Matrix3
}

class PoseStack {
  private readonly poses: Pose[] = []

  constructor() {
    this.poses.push({ pose: new THREE.Matrix4(), normal: new THREE.Matrix3() })
  }

  last() {
    return this.poses[this.poses.length - 1]
  }

  pushPose() {
    this.poses.push({ pose: this.last().pose.clone(), normal: this.last().normal.clone() })
  }

  popPose() {
    this.poses.pop()
  }

  translate(x: number, y: number, z: number) {
    this.last().pose.multiply(new THREE.Matrix4().makeTranslation(x, y, z))
  }

  mulPose(matrix: THREE.Matrix4) {
    this.last().pose.multiply(matrix)
    this.last().normal = new THREE.Matrix3().getNormalMatrix(this.last().pose)
  }
}

export async function renderHardcodedModel(
  layers: Record<EntityRenderType, FastMergeGeometry<keyof typeof ENTITY_ATTRIBUTES_MAP>>,
  [x, y, z]: [number, number, number],
  state: BlockState,
  hardcodedModel: HardcodedModelDefinition,
  lighter: BlockModelLighter,
) {
  // setup
  const root = hardcodedModel.model
  if (!root) return

  const texture = Object.entries(await queryBlock([state.name]))[0]
  if (!texture) return console.warn(`Hardcoded model ${state} not found texture`)

  const variables: Record<string, number | boolean> = {}
  Object.entries(hardcodedModel.vars || {}).forEach(([k, v]) => {
    variables[k] = typeof v === 'object' ? computeNumberProvider(v, state, variables) : v
  })

  await Promise.all(
    (Array.isArray(root) ? root : [root]).map(async (root) => {
      const tIndex = root.texIndex && computeNumberProvider(root.texIndex, state, variables)
      const special = texture[1]?.special[tIndex ?? 0]
      if (special === undefined)
        return console.warn(`Hardcoded model ${state} has an invalid texture index`)

      const textureRange = (await queryTexture([special]))[special]?.[0]
      if (!textureRange) return console.warn(`Hardcoded model ${state} has an invalid texture`)

      // bake
      const bakedPart = bakePart({ pose: {}, ...root }, state, root.texSize)

      // special op
      let lightCoords = await lighter.getLightCoords(state, x, y, z)
      if (hardcodedModel.ops?.includes('combine-chest')) {
        const type = state.properties.type || 'single'
        if (type !== 'single') {
          const facing = (state.properties.facing || 'south') as DirectionName
          const anotherAt = Y_DIRECTION_PERMUTATION[facing][type === 'left' ? 1 : 3]
          const anotherPart = moveTowards(x, y, z, anotherAt)
          lightCoords = Math.max(lightCoords, await lighter.getLightCoords(state, ...anotherPart))
        }
      }

      // compile
      const geometry = layers[hardcodedModel.layer || 'entity_solid']
      const tint = new THREE.Color(1, 1, 1)
      const poseStack = new PoseStack()
      poseStack.translate(x, y, z)
      compilePart(bakedPart, poseStack, geometry, textureRange, lightCoords, tint, state, variables)
    }),
  )
}

// Bake Steps --------------------------------------------------------------------------------------
function bakePart(
  part: PartDefinition,
  state: BlockState,
  materialSize: [number, number],
): BakedPart {
  const bakedFace = part.cubes?.flatMap((c) => bakeCube(sanitizeCube(c), materialSize))
  const children = Object.values(part.children || {})
  const selectedChildren = children
    .map((c) => {
      if (!Array.isArray(c)) return c
      const match = c.find((s) => conditionMatch(s.when, state.properties))
      return match?.model
    })
    .filter((c) => !!c)
  return {
    faces: bakedFace,
    children: selectedChildren.map((s) => bakePart(s, state, materialSize)),
    pose: Array.isArray(part.pose)
      ? [{ offset: part.pose }]
      : 'seq' in part.pose
        ? part.pose.seq
        : [part.pose],
  }
}

function sanitizeCube(cube: CubeDefinition | SimplifiedCubeDefinition): CubeDefinition {
  if (Array.isArray(cube))
    return {
      origin: cube.slice(0, 3) as any,
      dim: cube.slice(3, 6) as any,
      texCoords: cube.slice(6) as any,
    }
  return cube
}

function bakeCube(cube: CubeDefinition, materialSize: [number, number]) {
  const dirs = cube.faces
    ? Array.isArray(cube.faces)
      ? cube.faces
      : [...FACES].filter((p) => !(cube.faces as any).exclude.includes(p))
    : FACES

  let [minX, minY, minZ] = cube.origin
  const [width, height, depth] = cube.dim
  const [xTexOffs, yTexOffs] = cube.texCoords
  const [xTexSizeT, yTexSizeT] = cube.texScale || [1, 1]
  const xTexSize = xTexSizeT * materialSize[0]
  const yTexSize = yTexSizeT * materialSize[1]
  let maxX = minX + width
  let maxY = minY + height
  let maxZ = minZ + depth
  const [growX, growY, growZ] = cube.grow || [0, 0, 0]
  minX -= growX
  minY -= growY
  minZ -= growZ
  maxX += growX
  maxY += growY
  maxZ += growZ

  if (cube.mirror) {
    const tmp = maxX
    maxX = minX
    minX = tmp
  }

  const t0: PositionVertex = [minX, minY, minZ]
  const t1: PositionVertex = [maxX, minY, minZ]
  const t2: PositionVertex = [maxX, maxY, minZ]
  const t3: PositionVertex = [minX, maxY, minZ]
  const l0: PositionVertex = [minX, minY, maxZ]
  const l1: PositionVertex = [maxX, minY, maxZ]
  const l2: PositionVertex = [maxX, maxY, maxZ]
  const l3: PositionVertex = [minX, maxY, maxZ]

  const u0 = xTexOffs
  const u1 = xTexOffs + depth
  const u2 = xTexOffs + depth + width
  const u22 = xTexOffs + depth + width + width
  const u3 = xTexOffs + depth + width + depth
  const u4 = xTexOffs + depth + width + depth + width
  const v0 = yTexOffs
  const v1 = yTexOffs + depth
  const v2 = yTexOffs + depth + height

  const faces: BakedFace[] = []
  const _computeFace = (
    vertices: [PositionVertex, PositionVertex, PositionVertex, PositionVertex],
    [u0, v0, u1, v1]: [number, number, number, number],
    dir: DirectionName,
  ) => {
    const shouldFlip = cube.mirror && (dir === 'west' || dir === 'east')
    const normal = DIRECTION_VEC[shouldFlip ? DIRECTION_REVERSE[dir] : dir]
    const i0 = [...vertices[0], u1 / xTexSize, v0 / yTexSize] as Vertex
    const i1 = [...vertices[1], u0 / xTexSize, v0 / yTexSize] as Vertex
    const i2 = [...vertices[2], u0 / xTexSize, v1 / yTexSize] as Vertex
    const i3 = [...vertices[3], u1 / xTexSize, v1 / yTexSize] as Vertex
    if (cube.mirror) faces.push([i3, i2, i1, i0, normal])
    else faces.push([i0, i1, i2, i3, normal])
  }

  if (dirs.includes('down')) _computeFace([l1, l0, t0, t1], [u1, v0, u2, v1], 'down')
  if (dirs.includes('up')) _computeFace([t2, t3, l3, l2], [u2, v1, u22, v0], 'up')
  if (dirs.includes('west')) _computeFace([t0, l0, l3, t3], [u0, v1, u1, v2], 'west')
  if (dirs.includes('north')) _computeFace([t1, t0, t3, t2], [u1, v1, u2, v2], 'north')
  if (dirs.includes('east')) _computeFace([l1, t1, t2, l2], [u2, v1, u3, v2], 'east')
  if (dirs.includes('south')) _computeFace([l0, l1, l2, l3], [u3, v1, u4, v2], 'south')
  return faces
}

// Compile Steps -----------------------------------------------------------------------------------
function computeNumberProvider(
  provider: NumberProvider,
  state: BlockState,
  variables: Record<string, any>,
): number {
  if (typeof provider === 'number') return provider
  if ('name' in provider) return Number(variables[provider.name])
  const selected = provider.find((p) => !p.when || conditionMatch(p.when, state.properties))
  return selected ? computeNumberProvider(selected.value, state, variables) : 0
}

function compilePart(
  part: BakedPart,
  poseStack: PoseStack,
  geometry: FastMergeGeometry<keyof typeof ENTITY_ATTRIBUTES_MAP>,
  textureSprite: TextureRange,
  lightCoords: number,
  lightColor: THREE.Color,
  state: BlockState,
  variables: Record<string, any>,
) {
  if (part.pose.some((p) => p.shouldSkip && variables[p.shouldSkip] === 1)) return
  poseStack.pushPose()
  part.pose.forEach((p) => compilePose(poseStack, p, state, variables))
  const tint = [...part.pose].reverse().find((p) => !!p.tint)?.tint
  const nextColor = tint
    ? new THREE.Color(
        computeNumberProvider(tint[0], state, variables) / 255,
        computeNumberProvider(tint[1], state, variables) / 255,
        computeNumberProvider(tint[2], state, variables) / 255,
      )
    : lightColor
  if (part.faces)
    compileFaces(part.faces, poseStack.last(), geometry, textureSprite, lightCoords, nextColor)
  if (part.children)
    part.children.forEach((p) =>
      compilePart(p, poseStack, geometry, textureSprite, lightCoords, nextColor, state, variables),
    )
  poseStack.popPose()
}

function compilePose(
  poseStack: PoseStack,
  pose: PartPose,
  state: BlockState,
  variables: Record<string, any>,
) {
  const transform = new THREE.Matrix4()
  if (pose.offset) {
    const translation = pose.offset
    transform.makeTranslation(
      computeNumberProvider(translation[0], state, variables) / 16,
      computeNumberProvider(translation[1], state, variables) / 16,
      computeNumberProvider(translation[2], state, variables) / 16,
    )
  }
  if (pose.rotation) {
    const rotation = [
      (computeNumberProvider(pose.rotation[0], state, variables) / 180) * Math.PI,
      (computeNumberProvider(pose.rotation[1], state, variables) / 180) * Math.PI,
      (computeNumberProvider(pose.rotation[2], state, variables) / 180) * Math.PI,
    ] as const
    transform.multiply(new THREE.Matrix4().makeRotationZ(rotation[2]))
    transform.multiply(new THREE.Matrix4().makeRotationY(rotation[1]))
    transform.multiply(new THREE.Matrix4().makeRotationX(rotation[0]))
  }
  if (pose.scale) {
    if (Array.isArray(pose.scale)) {
      const scale = [
        computeNumberProvider(pose.scale[0], state, variables),
        computeNumberProvider(pose.scale[1], state, variables),
        computeNumberProvider(pose.scale[2], state, variables),
      ] as const
      transform.scale(new THREE.Vector3(...scale))
    } else {
      const scale = computeNumberProvider(pose.scale.all, state, variables)
      transform.scale(new THREE.Vector3(scale, scale, scale))
    }
  }
  poseStack.mulPose(transform)
}

function compileFaces(
  faces: BakedFace[],
  pose: Pose,
  geometry: FastMergeGeometry<keyof typeof ENTITY_ATTRIBUTES_MAP>,
  textureSprite: TextureRange,
  lightCoords: number,
  colorTint: THREE.Color,
) {
  faces.forEach((face) => {
    const normalVec = face[4].clone().applyMatrix3(pose.normal)
    const transformedVertex = (face.slice(0, 4) as Vertex[]).map((v) => {
      const destPos = new THREE.Vector3(v[0] / 16, v[1] / 16, v[2] / 16).applyMatrix4(pose.pose)
      return {
        position: [destPos.x, destPos.y, destPos.z],
        uv: [
          lerp(textureSprite[0], textureSprite[2], v[3]),
          lerp(1 - textureSprite[1], 1 - textureSprite[3], v[4]),
        ],
      }
    })
    const position = transformedVertex.flatMap((v) => v.position)
    const uv = transformedVertex.flatMap((v) => v.uv)
    const uv2 = [lightCoords, lightCoords, lightCoords, lightCoords].flatMap(unpackToShader)
    const color = [colorTint, colorTint, colorTint, colorTint].flatMap((c) => [c.r, c.g, c.b, 1])
    const normal = [normalVec, normalVec, normalVec, normalVec].flatMap((v) => [v.x, v.y, v.z])
    geometry.pushFace({ position, uv, uv2, color, normal }, [0, 1, 2, 2, 3, 0])
  })
}
