import { useFrame, useThree } from "@react-three/fiber"
import { useEffect, useMemo } from "react"
import { HalfFloatType, Vector2, WebGLRenderTarget } from "three"
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js"
import { OutputPass } from "three/addons/postprocessing/OutputPass.js"
import { RenderPass } from "three/addons/postprocessing/RenderPass.js"
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js"

export function Bloom() {
  const { gl, scene, camera, size, viewport } = useThree()
  const composer = useMemo(() => {
    const target = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType,
      samples: 4,
    })
    const made = new EffectComposer(gl, target)
    made.addPass(new RenderPass(scene, camera))
    made.addPass(new UnrealBloomPass(new Vector2(1, 1), 0.32, 0.5, 0.75))
    made.addPass(new OutputPass())
    return made
  }, [gl, scene, camera])

  useEffect(() => {
    composer.setPixelRatio(viewport.dpr)
    composer.setSize(size.width, size.height)
  }, [composer, size, viewport.dpr])
  useEffect(() => () => composer.dispose(), [composer])

  useFrame(() => composer.render(), 1)
  return null
}
