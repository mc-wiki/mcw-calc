import type { BlockState } from './types.ts'
import * as nbt from '@/utils/nbt.ts'
import { stateToKey } from './types.ts'

const REPLACE_SPACES = /\s/

export const AIR_KEY = '+'
export const STRUCTURE_VOID_KEY = '-'
export const AIR_STATE: BlockState = { name: 'air', properties: {} }
export const STRUCTURE_VOID_STATE: BlockState = { name: 'structure_void', properties: {} }

function strToState(state: string): [string[], BlockState] {
  let tintData: string[]
  if (state.includes('!')) {
    const tintSplitPoint = state.indexOf('!')
    tintData = state.substring(tintSplitPoint + 1).split(',')
    state = state.substring(0, tintSplitPoint)
  } else {
    tintData = []
  }

  const splitPoint = state.indexOf('[')
  if (splitPoint === -1) {
    return [tintData, { name: state, properties: {} }]
  } else {
    const name = state.substring(0, splitPoint)
    const propertiesStr = state.substring(splitPoint + 1, state.length - 1).split(',')
    const properties: Record<string, string> = {}
    propertiesStr.forEach((property) => {
      const [key, value] = property.split('=')
      properties[key] = value
    })
    return [tintData, { name, properties }]
  }
}

export class BlockStructure {
  readonly structure: BlockState[][][] // yzx
  readonly tints: ([number, number, number, number][] | null)[][][]

  readonly x: number
  readonly y: number
  readonly z: number

  constructor(structureStr: string, blocks: string[]) {
    const splitHeightLines = structureStr.split(';')
    let maxX = 0
    let maxZ = 0
    const maxY = splitHeightLines.length
    for (let y = 0; y < splitHeightLines.length; y++) {
      const splitLines = splitHeightLines[y].replace(REPLACE_SPACES, '').split(',')
      if (splitLines.length > maxZ) maxZ = splitLines.length
      for (let z = 0; z < splitLines.length; z++) {
        const line = splitLines[z]
        if (line.length > maxX) maxX = line.length
      }
    }

    this.x = maxX
    this.y = maxY
    this.z = maxZ

    const unmappedStructure = Array.from({ length: maxY }, () =>
      Array.from({ length: maxZ }, () => Array.from<string>({ length: maxX }).fill(AIR_KEY)),
    )
    for (let y = 0; y < splitHeightLines.length; y++) {
      const splitLines = splitHeightLines[y].replace(REPLACE_SPACES, '').split(',')
      for (let z = 0; z < splitLines.length; z++) {
        const line = splitLines[z]
        for (let x = 0; x < line.length; x++) {
          unmappedStructure[y][z][x] = line[x]
        }
      }
    }

    const nameStateMapping: Record<string, BlockState> = {}
    const tintMapping: Record<string, [number, number, number, number][] | null> = {}
    blocks.forEach((blockPair) => {
      const splitPoint = blockPair.indexOf('=')
      const blockName = blockPair.substring(0, splitPoint)
      const blockData = blockPair.substring(splitPoint + 1)
      const [tint, state] = strToState(blockData)
      nameStateMapping[blockName] = state

      if (tint.length === 0) return
      tintMapping[blockName] = tint.map((t) => {
        const number = Number.parseInt(t, 16)
        return [
          ((number >> 16) & 0xff) / 255,
          ((number >> 8) & 0xff) / 255,
          (number & 0xff) / 255,
          1,
        ]
      })
    })

    if (nameStateMapping[AIR_KEY]) {
      console.warn('Block key "+" is reserved for air, please do not use it in the block mapping')
    } else {
      nameStateMapping[AIR_KEY] = AIR_STATE
    }
    if (nameStateMapping[STRUCTURE_VOID_KEY]) {
      console.warn(
        'Block key "-" is reserved for structure void, please do not use it in the block mapping',
      )
    } else {
      nameStateMapping[STRUCTURE_VOID_KEY] = STRUCTURE_VOID_STATE
    }

    this.structure = unmappedStructure.map((v1) =>
      v1.map((v2) =>
        v2.map(
          (s) =>
            nameStateMapping[s] ??
            (console.warn(`No name mapping for block key '${s}', using default air (+)`),
            AIR_STATE),
        ),
      ),
    )

    this.tints = unmappedStructure.map((v1) =>
      v1.map((v2) => v2.map((s) => tintMapping[s] || null)),
    )
  }

  _makePalette = (ignoreAir: boolean) => {
    const transformed = this.structure
      .map((v1) => v1.map((v2) => v2.map((b) => [stateToKey(b, true), b])))
      .flat(2) as [string, BlockState][]
    const map = new Map(transformed)
    const palette = [...map.keys()].filter(k => !ignoreAir || k !== 'air')
    const paletteMapping = new Map<string, number>()
    palette.forEach((key, index) => paletteMapping.set(key, index))
    const paletteNbt = nbt.list(
      palette
        .map((key) => {
          const blockState = map.get(key)!
          const entries = Object.entries(blockState.properties)
          if (entries.length > 0) {
            const propertiesMap = Object.fromEntries(entries.map(([k, v]) => [k, nbt.string(v)]))
            return nbt.compound({
              Name: nbt.string(`minecraft:${blockState.name}`),
              Properties: nbt.compound(propertiesMap),
            })
          } else {
            return nbt.compound({ Name: nbt.string(blockState.name) })
          }
        }),
      'compound',
    )

    return { paletteMapping, paletteNbt }
  }

  saveAsStructureFile = () => {
    const { paletteMapping, paletteNbt } = this._makePalette(true)
    const blocks = [] as Record<string, any>[]
    this.structure.forEach((v1, y) =>
      v1.forEach((v2, z) =>
        v2.forEach((block, x) => {
          if (block.name === 'air') return
          blocks.push({
            pos: nbt.list([nbt.int(x), nbt.int(y), nbt.int(z)]),
            state: nbt.int(paletteMapping.get(stateToKey(block, true))!),
          })
        }),
      ),
    )
    const blocksNbt = nbt.list(
      blocks.map((block) => nbt.compound(block)),
      'compound',
    )
    const structureNbt = nbt.compound({
      size: nbt.list([nbt.int(this.x), nbt.int(this.y), nbt.int(this.z)]),
      palette: paletteNbt,
      blocks: blocksNbt,
      entities: nbt.list([], 'compound'),
      DataVersion: nbt.int(3837),
    })

    return nbt.gzip(nbt.writeUncompressedTag(structureNbt))
  }

  saveAsLitematic = () => {
    const { paletteMapping, paletteNbt } = this._makePalette(false)

    const packBits = Math.max(2, Math.ceil(Math.log2(paletteMapping.size)))
    const packingArrayLength = Math.ceil((packBits * this.x * this.y * this.z) / 64)
    const packingArray = new BigUint64Array(packingArrayLength)
    let offsetNow = 0
    let blocksCount = 0

    this.structure.forEach((v1) =>
      v1.forEach((v2) =>
        v2.forEach((block) => {
          if (block.name !== 'air' && block.name !== 'structure_void') blocksCount++

          const paletteIndex = BigInt(paletteMapping.get(stateToKey(block, true))!)
          const bitOffset = offsetNow * packBits
          const arrayOffset = bitOffset >> 6
          const bitShift = BigInt(bitOffset & 63)
          const bitsLeft = 64n - bitShift

          if (bitsLeft >= packBits) {
            packingArray[arrayOffset] |= paletteIndex << bitShift
          } else {
            packingArray[arrayOffset] |= (paletteIndex << bitShift) & ((1n << 64n) - 1n)
            packingArray[arrayOffset + 1] |= paletteIndex >> bitsLeft
          }
          offsetNow++
        }),
      ),
    )

    const packingNbt = nbt.longArray(Array.from(packingArray))
    const timeNow = Date.now()
    const litematicNbt = nbt.compound({
      Version: nbt.int(6),
      SubVersion: nbt.int(1),
      MinecraftDataVersion: nbt.int(3837),
      Metadata: nbt.compound({
        Name: nbt.string('Block Structure'),
        Author: nbt.string('Minecraft Wiki'),
        Description: nbt.string(''),
        RegionCount: nbt.int(1),
        TotalVolume: nbt.int(this.x * this.y * this.z),
        TotalBlocks: nbt.int(blocksCount),
        TimeCreated: nbt.long(BigInt(timeNow)),
        TimeModified: nbt.long(BigInt(timeNow)),
        EnclosingSize: nbt.compound({
          x: nbt.int(this.x),
          y: nbt.int(this.y),
          z: nbt.int(this.z),
        }),
      }),
      Regions: nbt.compound({
        Structure: nbt.compound({
          Position: nbt.compound({
            x: nbt.int(0),
            y: nbt.int(0),
            z: nbt.int(0),
          }),
          Size: nbt.compound({
            x: nbt.int(this.x),
            y: nbt.int(this.y),
            z: nbt.int(this.z),
          }),
          BlockStatePalette: paletteNbt,
          BlockStates: packingNbt,
          TileEntities: nbt.list([], 'compound'),
        }),
      }),
    })

    return nbt.gzip(nbt.writeUncompressedTag(litematicNbt))
  }
}
