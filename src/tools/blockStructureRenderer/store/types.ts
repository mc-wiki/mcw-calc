import type { TextureRange } from '../compiler/types.ts'

export type DirectionName = 'north' | 'south' | 'west' | 'east' | 'up' | 'down'
export const DIRECTIONS: DirectionName[] = ['down', 'up', 'north', 'south', 'west', 'east']
export const DIRECTION_ORDINAL: Record<DirectionName, number> = {
  down: 0,
  up: 1,
  north: 2,
  south: 3,
  west: 4,
  east: 5,
}

export function isHorizontalDirection(direction: DirectionName): boolean {
  return !isVerticalDirection(direction)
}

export function isVerticalDirection(direction: DirectionName): boolean {
  return direction === 'up' || direction === 'down'
}

export function getStepX(direction: DirectionName) {
  if (direction === 'east') return 1
  if (direction === 'west') return -1
  return 0
}

export function getStepZ(direction: DirectionName) {
  if (direction === 'south') return 1
  if (direction === 'north') return -1
  return 0
}

// Block data --------------------------------------------------------------------------------------
export interface BlockData {
  state: BlockStateModelCollection
  liquid: Record<string, LiquidComputationData>
  occlusion: Record<string, OcclusionFaceData>
  special: number[]
  hardcoded?: HardcodedModelDefinition
}

export interface BlockStateModelCollection {
  variants?: Record<string, ModelReference | ModelReferenceWithWeight[]>
  multipart?: ConditionalPart[]
}

export interface ModelReference {
  model: number
  uvlock?: boolean
  x?: number
  y?: number
}

export interface ModelReferenceWithWeight {
  model: number
  uvlock?: boolean
  x?: number
  y?: number
  weight?: number
}

export interface ConditionalPart {
  apply: ModelReference | ModelReferenceWithWeight[]
  when?: Record<string, string> | AndCondition | OrCondition
}

export interface AndCondition {
  AND: (Record<string, string> | AndCondition | OrCondition)[]
}

export interface OrCondition {
  OR: (Record<string, string> | AndCondition | OrCondition)[]
}

export type OcclusionFaceData = { [Key in DirectionName]?: number[][] } & {
  can_occlude: boolean
  emission?: number
  dampening?: number
  shape_light_occlusion?: boolean
  collision_full?: boolean
  shade_brightness?: number
  solid_render?: boolean
}

export interface LiquidComputationData {
  blocks_motion: boolean
  face_sturdy: string[]
}

// Model -------------------------------------------------------------------------------------------
export interface BlockModel {
  elements?: ModelElement[]
}

export interface ModelElement {
  from: number[]
  to: number[]
  rotation?: ModelRotation
  shade?: boolean
  shade_direction_override?: DirectionName
  light_emission?: number
  faces: Partial<Record<DirectionName, ModelFace>>
}

export interface ModelFace {
  texture: string
  uv?: number[]
  rotation?: number
  tintindex?: number
  cullface?: DirectionName
}

export interface ModelRotation {
  origin: number[]
  axis: 'x' | 'y' | 'z'
  angle: number
  rescale?: boolean
}

// Texture -----------------------------------------------------------------------------------------
export interface AnimatedTexture {
  frames: number[]
  time: number[]
  interpolate?: boolean
}

export type SourceTextureRange = TextureRange

// State -------------------------------------------------------------------------------------------
export interface BlockState {
  name: string
  properties: Record<string, string>
}

export function stateToKey(state: BlockState, waterlogged = false) {
  const filteredProperties = Object.entries(state.properties).filter(
    ([k]) => waterlogged || k !== 'waterlogged',
  )
  if (filteredProperties.length === 0) return state.name
  const propertiesString = filteredProperties
    .sort(([k1], [k2]) => k1.localeCompare(k2))
    .map(([k, v]) => `${k}=${v}`)
    .join(',')
  return `${state.name}[${propertiesString}]`
}

// Hardcoded Model ---------------------------------------------------------------------------------
export type EntityRenderType =
  'entity_solid' | 'entity_cutout' | 'entity_cutout_cull' | 'entity_translucent'

export type MayMultiple<A> = A | A[]

export interface HardcodedModelDefinition {
  mode?: 'no_model' | 'model'
  ops?: string[] // combine-chest
  vars?: Record<string, number | NumberProvider | boolean>
  layer?: EntityRenderType
  model?: MayMultiple<
    Omit<PartDefinition, 'pose' | 'name'> & {
      pose?: PartPose | [number, number, number] | { seq: PartPose[] }
      texSize: [number, number]
      texIndex?: NumberProvider
    }
  >
}

export interface PartSelection {
  when: Record<string, string> | AndCondition | OrCondition
  model: PartDefinition
}

export interface PartDefinition {
  pose: PartPose | [number, number, number] | { seq: PartPose[] }
  cubes?: (CubeDefinition | SimplifiedCubeDefinition)[]
  children?: Record<string, PartDefinition | PartSelection[]>
}

export interface CubeDefinition {
  comment?: string
  texCoords: [number, number]
  origin: [number, number, number]
  dim: [number, number, number]
  texScale?: [number, number]
  grow?: [number, number, number]
  mirror?: boolean
  faces?: DirectionName[] | { exclude: DirectionName[] }
}

export type SimplifiedCubeDefinition = number[] & { length: 8 } // x, y, z, w, h, d, xtex, ytex

export type NumberProvider =
  | number
  | { name: string }
  | { when: Record<string, string> | AndCondition | OrCondition; value: NumberProvider }[]

export interface PartPose {
  rotation?: [NumberProvider, NumberProvider, NumberProvider]
  offset?: [NumberProvider, NumberProvider, NumberProvider]
  scale?: { all: NumberProvider } | [NumberProvider, NumberProvider, NumberProvider]
  tint?: [NumberProvider, NumberProvider, NumberProvider]
  shouldSkip?: string
}
