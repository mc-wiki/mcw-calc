<script setup lang="ts">
import type { Renderer, Updater } from './renderer/types.ts'
import {
  CdxButton,
  CdxCheckbox,
  CdxField,
  CdxIcon,
  CdxSelect,
  CdxTextInput,
} from '@wikimedia/codex'
import { cdxIconCamera, cdxIconCut, cdxIconImage, cdxIconShare } from '@wikimedia/codex-icons'
import * as THREE from 'three/webgpu'
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BsrPopup from '@/tools/blockStructureRendererOld/BsrPopup.vue'
import { DEBUG_MODE, FORCE_WEBGL_RENDERING } from './const.ts'
import { ChunkBlockRenderer } from './renderer/block.ts'
import { LightUpdater } from './renderer/light.ts'
import { MarkRenderer } from './renderer/marks.ts'
import { computeRangeDiff, isSameRange, Range } from './renderer/types.ts'
import { fromDefaultCameraData, SceneController } from './scene/controller.ts'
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
const backgroundColor = ref(props.backgroundColorDefault)
const backgroundAlpha = ref(props.backgroundAlphaDefault)

const renderTarget = useTemplateRef('render-target')
// @ts-ignore lazy model binding
const controllerRef = ref<SceneController>(null)
const scene = new THREE.Scene()

// Ranges ------------------------------------------------------------------------------------------
const structure = new BlockStructure(props.structure, props.blocks)
const updateLight = ref(true)
const nowRange = ref([0, structure.y - 1])
const nowLightRange = ref([0, structure.y - 1])
const displayMarks = ref(true)

// Worker & Render System Setup --------------------------------------------------------------------
const worker = new Worker(new URL('./compiler/worker', import.meta.url), { type: 'module' })
const store = new Store(worker)
const animating = ref(true)
const textureMgr = new TextureManager(animating, store, worker)

const lightUpdater = new LightUpdater(updateLight, worker, structure)
const lightComputing = computed(() => lightUpdater.computing.value)
const updaterArray: Updater[] = [lightUpdater]
const chunkRenderer = new ChunkBlockRenderer(worker, structure, textureMgr)
const compiling = computed(() => chunkRenderer.pendingSize.value > 0)
const markRenderer = new MarkRenderer(displayMarks, structure.y, props.marks)
const rendererArray: Renderer[] = [chunkRenderer, markRenderer]

// Three.js Renderer Setup -------------------------------------------------------------------------
let renderer: THREE.WebGPURenderer | null = null
async function getRenderer() {
  if (renderer) return renderer
  renderer = new THREE.WebGPURenderer({
    alpha: true,
    antialias: false,
    forceWebGL: FORCE_WEBGL_RENDERING,
  }) // Do not enable antialiasing: it makes block edges black
  renderer.setPixelRatio(window.devicePixelRatio)
  renderer.domElement.tabIndex = 0
  await renderer.init()
  renderer.setClearColor(backgroundColor.value, backgroundAlpha.value / 255)
  return renderer
}

function updateDisplay(renderer: THREE.WebGPURenderer, controller: SceneController) {
  const rect = renderTarget.value?.getBoundingClientRect() ?? new DOMRect()
  const width = rect.right - rect.left
  const height = rect.bottom - rect.top
  controller.onResize(width, height)
  renderer.setSize(width, height)
}

function onAnimateLoop(renderer: THREE.WebGPURenderer, controller: SceneController) {
  requestAnimationFrame(() => onAnimateLoop(renderer, controller))
  controller.onAnimateLoop()
  rendererArray.forEach((r) => r.onAnimationLoop?.(scene))
  renderer.render(scene, controller.camera)
}

function doTickLoop() {
  textureMgr.onTickLoop()
}

function recompile(display: Range, update: Range[], remove: Range[] = []) {
  updaterArray.forEach((r) => r.onDisplayRangeChanged(scene, display, update, remove))
  rendererArray.forEach((r) => r.onDisplayRangeChanged(scene, display, update, remove))
}

onMounted(async () => {
  if (renderTarget.value) {
    const renderer = await getRenderer()
    renderTarget.value.appendChild(renderer.domElement)
    const controller = new SceneController(
      {
        fov: 60,
        zoom: 1,
        ...fromDefaultCameraData(props.cameraPosData ?? []),
      },
      renderer.domElement,
    )
    controllerRef.value = controller

    updateDisplay(renderer, controller)
    new ResizeObserver(() => updateDisplay(renderer, controller)).observe(renderTarget.value)
    const fullRange = new Range(0, structure.y - 1)
    recompile(fullRange, [fullRange])
    setInterval(doTickLoop, 1000 / 20)
    onAnimateLoop(renderer, controller)

    if (DEBUG_MODE) {
      renderTarget.value.parentElement?.appendChild(textureMgr.canvas)
    }
  }
})

// UI & Operations ---------------------------------------------------------------------------------
const displayModeStr = [
  t('blockStructureRenderer.displayModes.all'),
  t('blockStructureRenderer.displayModes.yRange'),
  t('blockStructureRenderer.displayModes.selectedY'),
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
  if (updateLight.value) {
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
watch([backgroundAlpha], async () =>
  (await getRenderer()).setClearAlpha(backgroundAlpha.value / 255),
)
watch([backgroundColor], async () => (await getRenderer()).setClearColor(backgroundColor.value))

watch([updateLight], (val) => {
  if (!val) return
  const lightRange = new Range(nowLightRange.value[0], nowLightRange.value[1])
  const nowRangeObj = new Range(nowRange.value[0], nowRange.value[1])
  const { update, remove } = computeRangeDiff(lightRange, nowRangeObj)
  lightUpdater.onDisplayRangeChanged(scene, nowRangeObj, update, remove)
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
      class="absolute top-1.5 right-1.5 p-2 rounded-sm bg-gray-200 bg-opacity-50"
    >
      <span v-if="lightComputing">
        {{ t('blockStructureRenderer.lightComputing') }}
      </span>
      <span v-else>
        {{ t('blockStructureRenderer.compiling', { chunks: chunkRenderer.pendingSize.value }) }}
      </span>
    </div>
    <div class="absolute bottom-0 right-0 p-2 flex gap-1.25">
      <BsrPopup :name="t('blockStructureRenderer.optionsCamera')" :icon="cdxIconCamera">
        <CdxCheckbox v-model.lazy="controllerRef.isOrthographic">
          {{ t('blockStructureRenderer.orthographic') }}
        </CdxCheckbox>
        <div
          :style="{
            display: 'flex',
            flexDirection: 'column',
            flexWrap: 'wrap',
            gap: '.5rem',
            width: 'max-content',
          }"
        >
          <CdxCheckbox v-model.lazy="controllerRef.manualMode">
            {{ t('blockStructureRenderer.cameraSetting.manual') }}
          </CdxCheckbox>
          <div
            v-if="controllerRef.manualMode"
            :style="{
              display: 'flex',
              flexDirection: 'column',
              gap: '.5rem',
            }"
          >
            <div
              :style="{
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                gap: '.5rem',
              }"
            >
              <span>{{ t('blockStructureRenderer.cameraSetting.position') }} (</span>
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
            <div
              :style="{
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                gap: '.5rem',
              }"
            >
              <span>{{ t('blockStructureRenderer.cameraSetting.direction') }} (</span>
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
          <template #label>
            {{ t('blockStructureRenderer.cameraZoom') }}
          </template>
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
          <template #label>
            {{ t('blockStructureRenderer.cameraFOV') }}
          </template>
        </CdxField>
        <CdxButton @click="controllerRef.reset">
          {{ t('blockStructureRenderer.resetCamera') }}
        </CdxButton>
      </BsrPopup>
      <BsrPopup :name="t('blockStructureRenderer.optionsScene')" :icon="cdxIconImage">
        <CdxCheckbox v-model="animating">
          {{ t('blockStructureRenderer.animatedTexture') }}
        </CdxCheckbox>
        <!--          <CdxCheckbox v-model="invisibleBlocks">-->
        <!--            {{ t('blockStructureRenderer.renderInvisibleBlocks') }}-->
        <!--          </CdxCheckbox>-->
        <CdxCheckbox v-if="props.marks.length > 0" v-model="displayMarks">
          {{ t('blockStructureRenderer.renderMarks') }}
        </CdxCheckbox>
        <CdxField>
          <input id="colorPicker" v-model="backgroundColor" type="color" />
          <template #label>
            {{ t('blockStructureRenderer.backgroundColor') }}
          </template>
        </CdxField>
        <CdxField>
          <CdxTextInput
            id="backgroundAlpha"
            v-model="backgroundAlpha"
            input-type="number"
            :min="0"
            :max="255"
            step="1"
          />

          <template #label>
            {{ t('blockStructureRenderer.backgroundAlpha') }}
          </template>
        </CdxField>
        <CdxField>
          <CdxSelect
            id="displayMode"
            v-model:selected="displayMode"
            :menu-items="displayModes"
            :style="{
              width: 'fit-content',
            }"
          />

          <template #label>
            {{ t('blockStructureRenderer.displayMode') }}
          </template>
        </CdxField>
        <CdxField v-if="displayMode !== displayModeStr[0]">
          <template #label>
            {{ t('blockStructureRenderer.renderRange') }}
          </template>
          <div
            :style="{
              display: 'flex',
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: '.5rem',
              width: 'max-content',
            }"
          >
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
            {{ t('blockStructureRenderer.displayMode.immediate') }}
          </CdxCheckbox>
          <CdxButton v-if="!immediateApplyRangeChange" @click="doApplyRangeChange">
            {{ t('blockStructureRenderer.displayMode.apply') }}
          </CdxButton>
        </div>
        <CdxCheckbox v-model="updateLight">
          {{ t('blockStructureRenderer.displayMode.updateLight') }}
        </CdxCheckbox>
      </BsrPopup>
      <BsrPopup :name="t('blockStructureRenderer.optionsExport')" :icon="cdxIconShare">
        <div
          :style="{
            display: 'flex',
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: '.5rem',
          }"
        >
          <CdxButton @click="saveRenderedImage">
            <CdxIcon :icon="cdxIconCut" />
            {{ t('blockStructureRenderer.saveImage') }}
          </CdxButton>
          <CdxButton @click="saveFile(structure.saveAsStructureFile())">
            {{ t('blockStructureRenderer.saveStructureFile') }}
          </CdxButton>
          <CdxButton @click="saveFile(structure.saveAsLitematic())">
            {{ t('blockStructureRenderer.saveLitematic') }}
          </CdxButton>
        </div>
      </BsrPopup>
    </div>
  </div>
</template>
