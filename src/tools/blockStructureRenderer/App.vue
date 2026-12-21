<script setup lang="ts">
import type { CLightmapInfo } from './renderer/lightmap.ts'
import type { Renderer, Updater } from './renderer/types.ts'
import {
  CdxButton,
  CdxCheckbox,
  CdxField,
  CdxIcon,
  CdxSelect,
  CdxTextInput,
} from '@wikimedia/codex'
import {
  cdxIconCamera,
  cdxIconCut,
  cdxIconImage,
  cdxIconLightbulb,
  cdxIconShare,
  cdxIconThreeDimensional,
} from '@wikimedia/codex-icons'
import * as THREE from 'three/webgpu'
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BsrPopup from './BsrPopup.vue'
import { DEBUG_MODE, FORCE_WEBGL_RENDERING } from './const.ts'
import { ChunkBlockRenderer } from './renderer/block.ts'
import { InvisibleBlockRenderer } from './renderer/invisible.ts'
import { LightUpdater } from './renderer/light.ts'
import { LightmapUpdater, OVERWORLD_PRESET } from './renderer/lightmap.ts'
import { MarkRenderer } from './renderer/marks.ts'
import { computeRangeDiff, isSameRange, Range } from './renderer/types.ts'
import { fromDefaultCameraData, SceneController } from './scene/controller.ts'
import { exportFramebufferToFile, exportTextureToFile } from './scene/debug.ts'
import { PostPipeline } from './scene/post-pipeline.ts'
import { Store } from './store/store.ts'
import { BlockStructure } from './store/structure.ts'
import { TextureManager } from './store/texture.ts'

const props = defineProps<{
  blocks: string[]
  structure: string
  marks: string[]

  cameraPosData: string[]
  orthographicDefault: boolean
  animatedTextureDefault: boolean
  showInvisibleBlocksDefault: boolean
  displayMarksDefault: boolean
  backgroundColorDefault: string
  backgroundAlphaDefault: number
}>()

const { t } = useI18n()
const bgColor = ref(props.backgroundColorDefault)
const bgAlpha = ref(props.backgroundAlphaDefault)

const renderTarget = useTemplateRef('render-target')
// @ts-ignore lazy model binding
const controllerRef = ref<SceneController>(null)
// @ts-ignore lazy model binding
const postPipelineRef = ref<PostPipeline>(null)
const scene = new THREE.Scene()
const ticks = ref(0)

// Ranges ------------------------------------------------------------------------------------------
const structure = new BlockStructure(props.structure, props.blocks)
const updateLight = ref(true)
const disableLighting = ref(false)
const nowRange = ref([0, structure.y - 1])
const nowLightRange = ref([0, structure.y - 1])
const displayMarks = ref(props.displayMarksDefault)
const invisibleBlocks = ref(props.showInvisibleBlocksDefault)

// Worker & Render System Setup --------------------------------------------------------------------
const worker = new Worker(new URL('./compiler/worker', import.meta.url), { type: 'module' })
const store = new Store(worker)
const animating = ref(props.animatedTextureDefault)
const textureMgr = new TextureManager(animating, store, worker)

const lightUpdater = new LightUpdater(updateLight, disableLighting, worker, structure)
const lightComputing = computed(() => lightUpdater.computing.value)
const lightmapInfo = ref<CLightmapInfo>({ brightness: 50 })
const lightmapUpdater = new LightmapUpdater(OVERWORLD_PRESET, lightmapInfo)
const updaterArray: Updater[] = [lightUpdater, lightmapUpdater]
const chunkRenderer = new ChunkBlockRenderer(worker, structure, lightmapUpdater, textureMgr)
const compiling = computed(() => chunkRenderer.pendingSize.value > 0)
const markRenderer = new MarkRenderer(displayMarks, structure.y, props.marks)
const invisibleRenderer = new InvisibleBlockRenderer(invisibleBlocks, structure)
const rendererArray: Renderer[] = [chunkRenderer, markRenderer, invisibleRenderer]

// Three.js Renderer Setup -------------------------------------------------------------------------
let renderer: THREE.WebGPURenderer | null = null
async function getRenderer() {
  if (renderer) return renderer
  renderer = new THREE.WebGPURenderer({
    alpha: true,
    antialias: false,
    forceWebGL: FORCE_WEBGL_RENDERING,
  }) // Do not enable antialiasing: it makes block edges black
  renderer.toneMapping = THREE.NoToneMapping
  renderer.outputColorSpace = THREE.NoColorSpace
  renderer.setPixelRatio(window.devicePixelRatio)
  renderer.domElement.tabIndex = 0
  await renderer.init()
  renderer.setClearColor(bgColor.value, bgAlpha.value / 255)
  return renderer
}

function updateDisplay(renderer: THREE.WebGPURenderer, controller: SceneController) {
  const rect = renderTarget.value?.getBoundingClientRect() ?? new DOMRect()
  const width = rect.right - rect.left
  const height = rect.bottom - rect.top
  controller.onResize(width, height)
  renderer.setSize(width, height)
  rendererArray.forEach((r) => r.onResize?.(width, height))
}

function onAnimateLoop(
  renderer: THREE.WebGPURenderer,
  controller: SceneController,
  postEffect: PostPipeline,
) {
  requestAnimationFrame(() => onAnimateLoop(renderer, controller, postEffect))
  controller.onAnimateLoop()
  rendererArray.forEach((r) => r.onAnimationLoop?.(scene))
  postEffect.render()
}

function doTickLoop() {
  const tickNow = ticks.value
  ticks.value += 1
  textureMgr.onTickLoop()
  updaterArray.forEach((r) => r.onTickLoop?.(tickNow))
  rendererArray.forEach((r) => r.onTickLoop?.(tickNow))
  chunkRenderer.sortTriangles(controllerRef.value!.camera)
}

function recompile(display: Range, update: Range[], remove: Range[] = []) {
  updaterArray.forEach((r) => r.onDisplayRangeChanged?.(scene, display, update, remove))
  rendererArray.forEach((r) => r.onDisplayRangeChanged?.(scene, display, update, remove))
}

onMounted(async () => {
  if (renderTarget.value) {
    const renderer = await getRenderer()
    renderTarget.value.appendChild(renderer.domElement)
    const controller = new SceneController(
      {
        fov: 70,
        zoom: 1,
        ...fromDefaultCameraData(props.cameraPosData ?? []),
      },
      renderer.domElement,
    )
    controllerRef.value = controller
    if (props.orthographicDefault) controller.isOrthographic.value = true

    updateDisplay(renderer, controller)
    new ResizeObserver(() => updateDisplay(renderer, controller)).observe(renderTarget.value)
    const fullRange = new Range(0, structure.y - 1)
    recompile(fullRange, [fullRange])
    setInterval(doTickLoop, 1000 / 20)

    const postPipeline = new PostPipeline(scene, renderer, controller)
    postPipelineRef.value = postPipeline
    onAnimateLoop(renderer, controller, postPipeline)
  }
})

// UI & Operations ---------------------------------------------------------------------------------
const displayModeStr = [
  t('blockStructureRenderer.range.displayModes.all'),
  t('blockStructureRenderer.range.displayModes.yRange'),
  t('blockStructureRenderer.range.displayModes.selectedY'),
]
const displayModes = displayModeStr.map((str) => ({ value: str }))
const displayMode = ref(displayModeStr[0])
const ySelected = ref(0)
const yRangeMin = ref(0)
const yRangeMax = ref(structure.y - 1)
const immediateApplyRangeChange = ref(false)

function saveRenderedImage() {
  const downloadLink = document.createElement('a')
  downloadLink.setAttribute('download', 'block_structure.png')
  renderer?.domElement.toBlob((blob) => {
    const url = URL.createObjectURL(blob!)
    downloadLink.setAttribute('href', url)
    downloadLink.click()
  })
}

async function saveFile(data: Promise<BlobPart>) {
  try {
    const downloadLink = document.createElement('a')
    downloadLink.setAttribute('download', 'block_structure.nbt')
    const blob = new Blob([await data])
    const url = URL.createObjectURL(blob)
    downloadLink.setAttribute('href', url)
    downloadLink.click()
  } catch (e) {
    console.error(e)
  }
}

function doApplyRangeChange() {
  const prevRangeVal = nowRange.value
  const prevRangeObj = new Range(prevRangeVal[0], prevRangeVal[1])

  const mode = displayModeStr.findIndex((str) => str === displayMode.value)
  if (mode === 1) {
    if ((!yRangeMin.value && yRangeMin.value !== 0) || (!yRangeMax.value && yRangeMax.value !== 0))
      return
    if (yRangeMax.value >= structure.y) return
    if (yRangeMin.value < 0) return
    if (yRangeMin.value > yRangeMax.value) return
    nowRange.value = [yRangeMin.value, yRangeMax.value]
  } else if (mode === 2) {
    if (!ySelected.value && ySelected.value !== 0) return
    if (ySelected.value < 0) return
    if (ySelected.value > structure.y) return
    nowRange.value = [ySelected.value, ySelected.value]
  } else {
    nowRange.value = [0, structure.y - 1]
  }
  const nowRangeVal = nowRange.value
  const nowRangeObj = new Range(nowRangeVal[0], nowRangeVal[1])

  if (isSameRange(prevRangeObj, nowRangeObj)) return
  if (updateLight.value && !disableLighting.value) {
    nowLightRange.value = nowRangeVal
    recompile(nowRangeObj, [nowRangeObj], [prevRangeObj])
  } else {
    const { update, remove } = computeRangeDiff(prevRangeObj, nowRangeObj)
    recompile(nowRangeObj, update, remove)
  }
}

watch([displayMode, yRangeMin, yRangeMax, ySelected], () => {
  if (immediateApplyRangeChange.value) doApplyRangeChange()
})

// Watchers for Rendering --------------------------------------------------------------------------
watch([bgColor, bgAlpha], async ([color, alpha]) =>
  (await getRenderer()).setClearColor(color, alpha / 255),
)

watch([updateLight], ([shouldUpdate]) => {
  if (!shouldUpdate) return
  const lightRange = new Range(nowLightRange.value[0], nowLightRange.value[1])
  const nowRangeObj = new Range(nowRange.value[0], nowRange.value[1])
  const { update, remove } = computeRangeDiff(lightRange, nowRangeObj)
  lightUpdater.onDisplayRangeChanged(scene, nowRangeObj, update, remove)
  chunkRenderer.onDisplayRangeChanged(scene, nowRangeObj, [nowRangeObj], [])
})

watch([disableLighting], ([disable]) => {
  const nowRangeObj = new Range(nowRange.value[0], nowRange.value[1])
  if (!disable) {
    const lightRange = new Range(nowLightRange.value[0], nowLightRange.value[1])
    const nowRangeObj = new Range(nowRange.value[0], nowRange.value[1])
    const { update, remove } = computeRangeDiff(lightRange, nowRangeObj)
    lightUpdater.onDisplayRangeChanged(scene, nowRangeObj, update, remove)
  }
  chunkRenderer.onDisplayRangeChanged(scene, nowRangeObj, [nowRangeObj], [])
})

watch([displayMarks], (val) => {
  const nowRangeObj = new Range(nowRange.value[0], nowRange.value[1])
  if (val) {
    markRenderer.onDisplayRangeChanged(scene, nowRangeObj, [nowRangeObj], [])
  } else {
    markRenderer.onDisplayRangeChanged(scene, nowRangeObj, [], [nowRangeObj])
  }
})

watch([invisibleBlocks], (val) => {
  const nowRangeObj = new Range(nowRange.value[0], nowRange.value[1])
  if (val) {
    invisibleRenderer.onDisplayRangeChanged(scene, nowRangeObj, [nowRangeObj], [])
  } else {
    invisibleRenderer.onDisplayRangeChanged(scene, nowRangeObj, [], [nowRangeObj])
  }
})

// Debuggers ---------------------------------------------------------------------------------------
const showAtlas = ref(false)
watch([showAtlas], ([val]) => {
  if (val) renderTarget.value?.parentElement?.appendChild(textureMgr.canvas)
  else textureMgr.canvas.remove()
})

const debugChunkRange = ref(false)
watch([debugChunkRange], ([val]) => {
  chunkRenderer.debugChunkRange.value = val
  const nowRangeVal = nowRange.value
  const nowRangeObj = new Range(nowRangeVal[0], nowRangeVal[1])
  chunkRenderer.onDisplayRangeChanged(scene, nowRangeObj, [nowRangeObj], [])
})
</script>

<template>
  <div
    :style="{
      height: 'min(60vw, 100vh)',
      width: 'min(60vw, 100vh)',
      position: 'relative',
    }"
  >
    <div
      ref="render-target"
      class="renderer-component"
      tabindex="0"
      :style="{
        width: 'min(60vw, 100vh)',
        height: 'min(60vw, 100vh)',
        position: 'relative',
      }"
    />
    <div
      v-if="compiling || lightComputing"
      class="absolute top-1.5 right-1.5 p-2 rounded-sm bg-opacity-50"
      style="background: var(--background-color-base)"
    >
      <span v-if="lightComputing">
        {{ t('blockStructureRenderer.status.light') }}
      </span>
      <span v-else>
        {{
          t('blockStructureRenderer.status.compile', { chunks: chunkRenderer.pendingSize.value })
        }}
      </span>
    </div>
    <div class="absolute bottom-0 right-0 p-2 flex gap-1.25">
      <BsrPopup :name="t('blockStructureRenderer.optionsScene')" :icon="cdxIconImage">
        <CdxCheckbox v-model="animating">
          {{ t('blockStructureRenderer.scene.animatedTexture') }}
        </CdxCheckbox>
        <CdxCheckbox v-model="invisibleBlocks">
          {{ t('blockStructureRenderer.scene.renderInvisibleBlocks') }}
        </CdxCheckbox>
        <CdxCheckbox v-if="props.marks.length > 0" v-model="displayMarks">
          {{ t('blockStructureRenderer.scene.renderMarks') }}
        </CdxCheckbox>
        <!--        <CdxCheckbox v-model="postPipelineRef.enableOIT">-->
        <!--          {{ t('blockStructureRenderer.scene.enableOIT') }}-->
        <!--        </CdxCheckbox>-->
        <CdxField>
          <CdxCheckbox v-model="disableLighting">
            {{ t('blockStructureRenderer.scene.disableLighting') }}
          </CdxCheckbox>
          <input id="colorPicker" v-model="bgColor" type="color" />
          <template #label>{{ t('blockStructureRenderer.scene.backgroundColor') }}</template>
        </CdxField>
        <CdxField>
          <CdxTextInput
            id="backgroundAlpha"
            v-model="bgAlpha"
            input-type="number"
            :min="0"
            :max="255"
            step="1"
          />
          <template #label>{{ t('blockStructureRenderer.scene.backgroundAlpha') }}</template>
        </CdxField>
        <CdxField>
          <CdxTextInput
            id="gamma"
            v-model="lightmapInfo.brightness"
            input-type="number"
            :min="0"
            :max="100"
            step="1"
          />
          <template #label>{{ t('blockStructureRenderer.scene.brightness') }}</template>
        </CdxField>
      </BsrPopup>
      <BsrPopup :name="t('blockStructureRenderer.optionsRange')" :icon="cdxIconThreeDimensional">
        <CdxField>
          <CdxSelect
            id="displayMode"
            v-model:selected="displayMode"
            :menu-items="displayModes"
            class="w-fit"
          />
          <template #label>{{ t('blockStructureRenderer.range.displayMode') }}</template>
        </CdxField>
        <CdxField v-if="displayMode !== displayModeStr[0]">
          <template #label>{{ t('blockStructureRenderer.range.renderRange') }}</template>
          <div class="flex flex-row flex-wrap items-center gap-2 w-max">
            <CdxTextInput
              v-if="displayMode === displayModeStr[1]"
              v-model="yRangeMin"
              style="min-width: 100px"
              input-type="number"
              min="0"
              :max="Math.max(yRangeMax, 0)"
              step="1"
            />
            <span v-if="displayMode === displayModeStr[1]"> - </span>
            <CdxTextInput
              v-if="displayMode === displayModeStr[1]"
              v-model="yRangeMax"
              style="min-width: 100px"
              input-type="number"
              :min="Math.min(yRangeMin, structure.y - 1)"
              :max="structure.y - 1"
              step="1"
            />
            <CdxTextInput
              v-if="displayMode === displayModeStr[2]"
              v-model="ySelected"
              style="min-width: 100px"
              input-type="number"
              min="0"
              :max="structure.y - 1"
              step="1"
            />
          </div>
        </CdxField>
        <div class="flex flex-row gap-2 items-center py-2">
          <CdxCheckbox v-model="immediateApplyRangeChange" class="flex-1">
            {{ t('blockStructureRenderer.range.immediate') }}
          </CdxCheckbox>
          <CdxButton v-if="!immediateApplyRangeChange" @click="doApplyRangeChange">
            {{ t('blockStructureRenderer.range.apply') }}
          </CdxButton>
        </div>
        <CdxCheckbox v-model="updateLight">
          {{ t('blockStructureRenderer.range.updateLight') }}
        </CdxCheckbox>
      </BsrPopup>
      <BsrPopup :name="t('blockStructureRenderer.optionsCamera')" :icon="cdxIconCamera">
        <CdxCheckbox v-model.lazy="controllerRef.isOrthographic">
          {{ t('blockStructureRenderer.camera.orthographic') }}
        </CdxCheckbox>
        <div class="flex flex-col flex-wrap gap-2 w-max">
          <CdxCheckbox v-model.lazy="controllerRef.manualMode">
            {{ t('blockStructureRenderer.camera.manual') }}
          </CdxCheckbox>
          <div v-if="controllerRef.manualMode" class="flex flex-col gap-2">
            <div class="flex flex-row items-center gap-2">
              <span>{{ t('blockStructureRenderer.camera.position') }} (</span>
              <CdxTextInput
                v-model.lazy="controllerRef.cameraX"
                input-type="number"
                step="0.1"
                style="min-width: 100px"
              />
              <span>, </span>
              <CdxTextInput
                v-model.lazy="controllerRef.cameraY"
                input-type="number"
                step="0.1"
                style="min-width: 100px"
              />
              <span>, </span>
              <CdxTextInput
                v-model.lazy="controllerRef.cameraZ"
                input-type="number"
                step="0.1"
                style="min-width: 100px"
              />
              <span>)</span>
            </div>
            <div class="flex flex-row items-center gap-2">
              <span>{{ t('blockStructureRenderer.camera.direction') }} (</span>
              <CdxTextInput
                v-model.lazy="controllerRef.pitch"
                input-type="number"
                step="0.1"
                style="min-width: 100px"
              />
              <span>, </span>
              <CdxTextInput
                v-model.lazy="controllerRef.yaw"
                input-type="number"
                step="0.1"
                style="min-width: 100px"
              />
              <span>)</span>
            </div>
          </div>
        </div>
        <CdxField v-if="controllerRef.isOrthographic" style="margin-bottom: 0.5em">
          <CdxTextInput
            id="cameraZoom"
            v-model.lazy="controllerRef.zoom"
            input-type="number"
            :min="0.1"
            :max="100"
            step="0.1"
          />
          <template #label>{{ t('blockStructureRenderer.camera.zoom') }}</template>
        </CdxField>
        <CdxField v-else style="margin-bottom: 0.5em">
          <CdxTextInput
            id="cameraFOV"
            v-model.lazy="controllerRef.fov"
            input-type="number"
            :min="30"
            :max="110"
            step="1"
          />
          <template #label>{{ t('blockStructureRenderer.camera.fov') }}</template>
        </CdxField>
        <CdxButton @click="controllerRef.reset">
          {{ t('blockStructureRenderer.camera.reset') }}
        </CdxButton>
      </BsrPopup>
      <BsrPopup :name="t('blockStructureRenderer.optionsExport')" :icon="cdxIconShare">
        <div class="flex flex-col flex-wrap gap-2">
          <CdxButton @click="saveRenderedImage">
            <CdxIcon :icon="cdxIconCut" />
            {{ t('blockStructureRenderer.export.image') }}
          </CdxButton>
          <CdxButton @click="saveFile(structure.saveAsStructureFile())">
            {{ t('blockStructureRenderer.export.structure') }}
          </CdxButton>
          <CdxButton @click="saveFile(structure.saveAsLitematic())">
            {{ t('blockStructureRenderer.export.litematic') }}
          </CdxButton>
        </div>
      </BsrPopup>
      <BsrPopup v-if="DEBUG_MODE" name="Debug" :icon="cdxIconLightbulb">
        <div class="flex flex-col gap-2 items-start">
          <CdxCheckbox v-model="showAtlas"> Show Atlas </CdxCheckbox>
          <CdxCheckbox v-model="debugChunkRange"> Debug Chunk Range </CdxCheckbox>
          <CdxButton
            @click="
              exportTextureToFile(renderer!, lightmapUpdater.lightmap, 16, 16, 'lightmap.png')
            "
          >
            Export lightmap
          </CdxButton>
          <CdxButton
            @click="exportFramebufferToFile(renderer!, scene, controllerRef.camera, 'fb.png')"
          >
            Export framebuffer
          </CdxButton>
          <CdxButton @click="console.warn(`avg sort time: ${chunkRenderer.sortTime.value}ms`)">
            Display Sort Time
          </CdxButton>
        </div>
      </BsrPopup>
    </div>
  </div>
</template>
