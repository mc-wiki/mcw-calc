// MAIN THREAD ALGORITHM

import type { Ref } from 'vue'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import * as THREE from 'three/webgpu'
import { ref, watch } from 'vue'
import { VECTOR_Y_ONE, VECTOR_Z_ONE } from '../const.ts'

type NumberRef = Ref<number, number>

const MOVING_KEYS = ['a', 'd', 'w', 's', ' ', 'shift']
const ORTHOGRAPHIC_DEFAULT_VIEWPORT = 50

export interface ControllerInit {
  // perspective
  fov: number
  // orthographic
  zoom: number
  // init position and angle
  position: THREE.Vector3
  pitch: number
  yaw: number
}

function parsePosition(value?: string) {
  if (value) {
    const pos = value.split(',')
    const x = Number.parseFloat(pos[0].trim())
    const y = Number.parseFloat(pos[1].trim())
    const z = Number.parseFloat(pos[2].trim())
    if (!Number.isNaN(x) && !Number.isNaN(y) && !Number.isNaN(z)) return [x, y, z]
  }
}

function parseRotation(value?: string): [number, number] | undefined {
  if (value) {
    const pos = value.split(',')
    const x = Number.parseFloat(pos[0].trim())
    const y = Number.parseFloat(pos[1].trim())
    if (!Number.isNaN(x) && !Number.isNaN(y)) return [x, y]
  }
}

export function fromDefaultCameraData(data: string[]) {
  return {
    position: new THREE.Vector3(...(parsePosition(data[0]) ?? [-3, 0, 0])),
    pitch: Math.max(-90, Math.min(90, parseRotation(data[1])?.[0] ?? 0)),
    yaw: Math.max(-180, Math.min(180, parseRotation(data[1])?.[1] ?? 0)),
  }
}

export class SceneController {
  private readonly perspectiveCamera = new THREE.PerspectiveCamera()
  private readonly orthographicCamera = new THREE.OrthographicCamera(
    -ORTHOGRAPHIC_DEFAULT_VIEWPORT / 2,
    ORTHOGRAPHIC_DEFAULT_VIEWPORT / 2,
    ORTHOGRAPHIC_DEFAULT_VIEWPORT / 2,
    -ORTHOGRAPHIC_DEFAULT_VIEWPORT / 2,
    0.1,
    1000,
  )

  public isOrthographic = ref(false)
  private control: OrbitControls

  constructor(
    private readonly init: ControllerInit,
    private readonly domElement: HTMLElement,
  ) {
    this.domElement = domElement
    domElement.addEventListener('keydown', this._listenKeyEvent(true))
    domElement.addEventListener('keyup', this._listenKeyEvent(false))
    domElement.addEventListener('wheel', this._listenWheelEvent)

    const x = (init.pitch * Math.PI) / 180
    const y = -(init.yaw * Math.PI) / 180
    const rotation = new THREE.Euler(x, y, 0, 'YXZ')

    this.perspectiveCamera.fov = init.fov
    this.perspectiveCamera.position.set(init.position.x, init.position.y, init.position.z)
    this.perspectiveCamera.setRotationFromEuler(rotation)
    this.perspectiveCamera.updateProjectionMatrix()
    this.orthographicCamera.zoom = init.zoom
    this.orthographicCamera.position.set(init.position.x, init.position.y, init.position.z)
    this.orthographicCamera.setRotationFromEuler(rotation)
    this.orthographicCamera.updateProjectionMatrix()

    this.control = new OrbitControls(this.perspectiveCamera, domElement)
    this.control.target = init.position.clone().add(VECTOR_Z_ONE.clone().applyEuler(rotation))
    this.control.enableZoom = false
    this.control.update()
    this.control.addEventListener('change', this._listenControl)

    this.cameraX = ref(init.position.x)
    this.cameraY = ref(init.position.y)
    this.cameraZ = ref(init.position.z)
    this.pitch = ref(init.pitch)
    this.yaw = ref(init.yaw)
    this.zoom = ref(init.zoom)
    this.fov = ref(init.fov)

    watch([this.cameraX, this.cameraY, this.cameraZ], this._listenCameraPos)
    watch([this.yaw, this.pitch], this._listenCameraAngle)
    watch([this.zoom], this._listenCameraZoom)
    watch([this.fov], this._listenCameraFOV)
    watch([this.isOrthographic], this._switchControl)
    watch([this.manualMode], ([mode]) => (this.control.enabled = !mode))
  }

  get camera() {
    return this.isOrthographic.value ? this.orthographicCamera : this.perspectiveCamera
  }

  get disabledCamera() {
    return this.isOrthographic.value ? this.perspectiveCamera : this.orthographicCamera
  }

  private _switchControl = () => {
    this.control.dispose()
    this.control = new OrbitControls(this.camera, this.domElement)
    const position = this.disabledCamera.position
    const rotation = this.disabledCamera.rotation
    this.camera.position.set(position.x, position.y, position.z)
    this.control.target = position.clone().add(VECTOR_Z_ONE.clone().applyEuler(rotation))
    this.control.enableZoom = false
    this.control.enabled = !this.manualMode.value
    this.control.update()
    this.camera.updateProjectionMatrix()
    this.control.addEventListener('change', this._listenControl)
  }

  reset = () => {
    const init = this.init

    this.cameraX.value = init.position.x
    this.cameraY.value = init.position.y
    this.cameraZ.value = init.position.z
    this.pitch.value = init.pitch
    this.yaw.value = init.yaw
    this.zoom.value = this.init.zoom
    this.fov.value = this.init.fov

    const x = (init.pitch * Math.PI) / 180
    const y = -(init.yaw * Math.PI) / 180
    const rotation = new THREE.Euler(x, y, 0, 'YXZ')

    this.perspectiveCamera.fov = init.fov
    this.perspectiveCamera.position.set(init.position.x, init.position.y, init.position.z)
    this.perspectiveCamera.setRotationFromEuler(rotation)
    this.perspectiveCamera.updateProjectionMatrix()
    this.orthographicCamera.zoom = init.zoom
    this.orthographicCamera.position.set(init.position.x, init.position.y, init.position.z)
    this.orthographicCamera.setRotationFromEuler(rotation)
    this.orthographicCamera.updateProjectionMatrix()
    this.control.target = init.position.clone().add(VECTOR_Z_ONE.clone().applyEuler(rotation))
    this.control.update()
  }

  onResize(width: number, height: number) {
    this.perspectiveCamera.aspect = width / height
    this.perspectiveCamera.updateProjectionMatrix()
    this.orthographicCamera.left = (-width / height / 2) * ORTHOGRAPHIC_DEFAULT_VIEWPORT
    this.orthographicCamera.right = (width / height / 2) * ORTHOGRAPHIC_DEFAULT_VIEWPORT
    this.orthographicCamera.top = (1 / 2) * ORTHOGRAPHIC_DEFAULT_VIEWPORT
    this.orthographicCamera.bottom = (-1 / 2) * ORTHOGRAPHIC_DEFAULT_VIEWPORT
    this.orthographicCamera.updateProjectionMatrix()
    this.control.update()
  }

  // Reactive arguments ----------------------------------------------------------------------------

  public readonly cameraX: NumberRef
  public readonly cameraY: NumberRef
  public readonly cameraZ: NumberRef
  public readonly pitch: NumberRef
  public readonly yaw: NumberRef
  public readonly zoom: NumberRef
  public readonly fov: NumberRef

  public readonly manualMode = ref(false)

  _listenControl = () => {
    if (this.manualMode.value) return
    ;[this.cameraX.value, this.cameraY.value, this.cameraZ.value] = this.camera.position
    const euler = this.camera.rotation.reorder('YXZ')
    this.pitch.value = -(euler.x * 180) / Math.PI
    const computedYaw = 180 - (euler.y * 180) / Math.PI
    this.yaw.value = computedYaw >= 180 ? computedYaw - 360 : computedYaw
    this.camera.updateProjectionMatrix()
  }

  _listenCameraPos = () => {
    if (!this.manualMode.value) return
    const newPosition = new THREE.Vector3(
      this.cameraX.value,
      this.cameraY.value,
      this.cameraZ.value,
    )
    const diff = newPosition.sub(this.camera.position)
    this.camera.position.set(this.cameraX.value, this.cameraY.value, this.cameraZ.value)
    this.control.target.add(diff)
    this.control.update()
    this.camera.updateProjectionMatrix()
  }

  _listenCameraAngle = () => {
    if (!this.manualMode.value) return
    this.pitch.value = Math.min(90, Math.max(-90, this.pitch.value))
    this.yaw.value = Math.min(180, Math.max(-180, this.yaw.value))
    const x = (this.pitch.value * Math.PI) / 180
    const y = -(this.yaw.value * Math.PI) / 180
    const rotation = new THREE.Euler(x, y, 0, 'YXZ')
    this.control.target = this.camera.position
      .clone()
      .add(VECTOR_Z_ONE.clone().applyEuler(rotation))
    this.control.update()
    this.camera.updateProjectionMatrix()
  }

  _listenCameraZoom = () => {
    if (!this.manualMode.value) return
    this.zoom.value = Math.max(0.1, this.zoom.value)
    this.orthographicCamera.zoom = this.zoom.value
    this.orthographicCamera.updateProjectionMatrix()
  }

  _listenCameraFOV = () => {
    if (!this.manualMode.value) return
    this.fov.value = Math.min(110, Math.max(30, this.fov.value))
    this.perspectiveCamera.fov = this.fov.value
    this.perspectiveCamera.updateProjectionMatrix()
  }

  _listenKeyEvent(press: boolean) {
    return (event: KeyboardEvent) => {
      event.preventDefault()
      if (this.manualMode.value) return
      const index = MOVING_KEYS.indexOf(event.key.toLowerCase())
      if (index === -1) return
      this.moving[index].value = press
    }
  }

  _listenWheelEvent = (event: WheelEvent) => {
    event.preventDefault()
    if (this.manualMode.value) return
    if (this.isOrthographic) {
      this.fov.value = Math.min(110, Math.max(30, this.fov.value + event.deltaY * 0.01))
    } else {
      this.zoom.value = Math.max(0.1, this.zoom.value - event.deltaY * 0.0001)
    }
  }

  // Move control ----------------------------------------------------------------------------------
  private readonly lastTime = ref(Date.now())
  private readonly isLeftMoving = ref(false)
  private readonly isRightMoving = ref(false)
  private readonly isForwardMoving = ref(false)
  private readonly isBackwardMoving = ref(false)
  private readonly isUpMoving = ref(false)
  private readonly isDownMoving = ref(false)
  private readonly moving = [
    this.isLeftMoving,
    this.isRightMoving,
    this.isForwardMoving,
    this.isBackwardMoving,
    this.isUpMoving,
    this.isDownMoving,
  ]

  onAnimateLoop() {
    const delta = (Date.now() - this.lastTime.value) / 1000
    this.lastTime.value = Date.now()
    const moveSpeed = 5 * delta
    let x = 0
    let y = 0
    let z = 0
    if (this.isForwardMoving.value) z += moveSpeed
    if (this.isBackwardMoving.value) z -= moveSpeed
    if (this.isLeftMoving.value) x -= moveSpeed
    if (this.isRightMoving.value) x += moveSpeed
    if (this.isUpMoving.value) y += moveSpeed
    if (this.isDownMoving.value) y -= moveSpeed

    const moveVector = [0, 0, 0]
    if (x || z) {
      const forward = new THREE.Vector3()
      this.camera.getWorldDirection(forward)
      forward.y = 0
      forward.normalize()
      const right = new THREE.Vector3()
      right.crossVectors(forward, VECTOR_Y_ONE)
      moveVector[0] = x * right.x + z * forward.x
      moveVector[2] = x * right.z + z * forward.z
    }
    if (y) {
      moveVector[1] = y
    }

    if (moveVector.some((n) => n !== 0)) {
      const newX = (this.cameraX.value += moveVector[0])
      const newY = (this.cameraY.value += moveVector[1])
      const newZ = (this.cameraZ.value += moveVector[2])
      this.control.target.add(new THREE.Vector3(...moveVector))
      this.camera.position.set(newX, newY, newZ)
      this.camera.updateProjectionMatrix()
      this.control.update()
    }
  }
}
