import * as THREE from 'three/webgpu'

export async function exportTexture(
  renderer: THREE.WebGPURenderer,
  texture: THREE.Texture,
  width: number,
  height: number,
  canvas: HTMLCanvasElement,
) {
  const renderTarget = new THREE.WebGLRenderTarget(width, height)

  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  const material = new THREE.MeshBasicMaterial({ map: texture })
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  scene.add(quad)

  const prevTarget = renderer.getRenderTarget()
  renderer.setRenderTarget(renderTarget)
  renderer.render(scene, camera)

  const pixels = await renderer.readRenderTargetPixelsAsync(renderTarget, 0, 0, width, height)
  renderer.setRenderTarget(prevTarget)
  renderTarget.dispose()
  material.dispose()
  quad.geometry.dispose()

  const ctx = canvas.getContext('2d')!
  const imageData = ctx.createImageData(width, height)

  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 4
    const dstRow = y * width * 4
    imageData.data.set(pixels.subarray(srcRow, srcRow + width * 4), dstRow)
  }
  ctx.putImageData(imageData, 0, 0)
}

export async function exportTextureToCanvas(
  renderer: THREE.WebGPURenderer,
  texture: THREE.Texture,
  width: number,
  height: number,
) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  await exportTexture(renderer, texture, width, height, canvas)
  return canvas
}

export async function exportTextureToFile(
  renderer: THREE.WebGPURenderer,
  texture: THREE.Texture,
  width: number,
  height: number,
  filename: string,
) {
  const canvas = await exportTextureToCanvas(renderer, texture, width, height)
  canvas.toBlob((blob) => {
    if (!blob) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = filename
    link.click()
    URL.revokeObjectURL(link.href)
  }, 'image/png')
}
