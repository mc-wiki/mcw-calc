<script setup lang="ts">
import type { Renderer, Updater } from './renderer/types.ts'
import { CdxButton, CdxCheckbox, CdxField, CdxIcon, CdxTextInput } from '@wikimedia/codex'
import { cdxIconCamera, cdxIconCut, cdxIconShare } from '@wikimedia/codex-icons'
import * as THREE from 'three/webgpu'
import { onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BsrPopup from '@/tools/blockStructureRendererOld/BsrPopup.vue'
import { DEBUG_MODE, FORCE_WEBGL_RENDERING } from './const.ts'
import { ChunkBlockRenderer } from './renderer/block.ts'
import { LightUpdater } from './renderer/light.ts'
import { MarkRenderer } from './renderer/marks.ts'
import { Range } from './renderer/types.ts'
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

// Worker & Render System Setup --------------------------------------------------------------------
const structure = new BlockStructure(props.structure, props.blocks)
const worker = new Worker(new URL('./compiler/worker', import.meta.url), { type: 'module' })
const store = new Store(worker)
const textureMgr = new TextureManager(store, worker)

const updaterArray: Updater[] = [new LightUpdater(worker, structure)]
const chunkRenderer = new ChunkBlockRenderer(worker, structure, textureMgr)
const rendererArray: Renderer[] = [chunkRenderer, new MarkRenderer(structure.y, props.marks)]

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
  return renderer
}

function updateDisplay(renderer: THREE.WebGPURenderer, controller: SceneController) {
  const rect = renderTarget.value?.getBoundingClientRect() ?? new DOMRect()
  const width = rect.right - rect.left
  const height = rect.bottom - rect.top
  controller.onResize(width, height)
  renderer.setSize(width, height)
}

function onAnimateLoop(
  renderer: THREE.WebGPURenderer,
  scene: THREE.Scene,
  controller: SceneController,
) {
  requestAnimationFrame(() => onAnimateLoop(renderer, scene, controller))
  controller.onAnimateLoop()
  rendererArray.forEach((r) => r.onAnimationLoop?.(scene))
  renderer.render(scene, controller.camera)
}

function doTickLoop() {
  textureMgr.onTickLoop()
}

function recompile(scene: THREE.Scene) {
  const updateRange = new Range(structure.y, 0)
  const removeRange = new Range(0, 0)
  updaterArray.forEach((r) => r.onDisplayRangeChanged(scene, updateRange, removeRange))
  rendererArray.forEach((r) => r.onDisplayRangeChanged(scene, updateRange, removeRange))
}

onMounted(async () => {
  if (renderTarget.value) {
    const renderer = await getRenderer()
    const scene = new THREE.Scene()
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
    recompile(scene)
    setInterval(doTickLoop, 1000 / 20)
    onAnimateLoop(renderer, scene, controller)

    if (DEBUG_MODE) {
      renderTarget.value.parentElement?.appendChild(textureMgr.canvas)
    }
  }
})

// watch -------------------------------------------------------------------------------------------
watch([backgroundAlpha], async () =>
  (await getRenderer()).setClearAlpha(backgroundAlpha.value / 255),
)
watch([backgroundColor], async () => (await getRenderer()).setClearColor(backgroundColor.value))

// UI & Operations ---------------------------------------------------------------------------------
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
    <div v-if="chunkRenderer.compiling" class="absolute top-0 right-0 p-2">
      {{ t('blockStructureRenderer.compiling', { chunks: chunkRenderer.pendingSize.value }) }}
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
