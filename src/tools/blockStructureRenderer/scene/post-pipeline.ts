import { oitPass } from 'three/addons/tsl/display/OITPassNode.js'
import * as THREE from 'three/webgpu'
import { ref, watch } from 'vue'
import { SceneController } from './controller.ts'

export class PostPipeline {
  public readonly enableOIT = ref(false)

  private oitPipeline: THREE.RenderPipeline;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGPURenderer,
    private readonly controller: SceneController,
  ) {
    this.oitPipeline = new THREE.RenderPipeline(renderer)
    this.oitPipeline.outputNode = oitPass(scene, controller.camera)

    watch(
      [controller.isOrthographic],
      () => (this.oitPipeline.outputNode = oitPass(scene, controller.camera)),
    )
  }

  render() {
    // if (this.enableOIT.value) {
    //   this.oitPipeline.render()
    // } else {
      this.renderer.render(this.scene, this.controller.camera)
    // }
  }
}
