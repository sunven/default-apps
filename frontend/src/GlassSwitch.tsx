import { HStack } from '@astryxdesign/core/HStack'
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'

const NEUTRAL = 128

// Optics of the sliding selection lens, following the model in gentpan/liquidglass:
// a Snell-refracted squircle rim, inward sampling (convex lens), baked rim light.
const LENS = {
 refraction: 12, // px of bend at the rim
 bezel: 0.6, // curved rim width as a share of the half short side
 curvature: 3.5, // surface profile exponent
 ior: 1.5, // index of refraction
 chroma: 0.2, // blue bends (1 + chroma) times as far as red
 specular: 0.65, // rim highlight strength
 specularWidth: 1.5, // crisp rim line width, px
 lightAngle: -120, // degrees; -90 is straight above
} as const

type Engine = 'blink' | 'webkit' | 'gecko' | 'unknown'

function detectEngine(): Engine {
 if (typeof navigator === 'undefined') return 'unknown'
 const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands
 if (brands?.some(entry => /Chromium/.test(entry.brand))) return 'blink'
 const agent = navigator.userAgent
 if (/Firefox\//.test(agent)) return 'gecko'
 // Every iOS browser is WebKit; their UAs carry CriOS/FxiOS rather than Chrome/Firefox.
 if (/AppleWebKit\//.test(agent) && !/Chrome\/|Chromium\/|Edg\//.test(agent)) return 'webkit'
 return /Chrome\//.test(agent) ? 'blink' : 'unknown'
}

const ENGINE = detectEngine()

const profileCache = new Map<string, Float32Array>()

// Normalised bend m(s) for s = (distance from the rim) / bezel in [0, 1]. The surface height is
// h(s) = (1 - (1 - s)^k)^(1/k); a ray tilted by theta refracts to asin(sin(theta) / ior) and the
// lateral offset grows with tan(theta - refracted), maximal at the rim and zero on the flat top.
function profileTable(curvature: number, ior: number) {
 const key = `${curvature}|${ior}`
 const cached = profileCache.get(key)
 if (cached) return cached
 const steps = 512
 const table = new Float32Array(steps + 1)
 let max = 0
 for (let step = 0; step <= steps; step++) {
  const s = Math.min(step / steps, 1 - 1e-6)
  const a = Math.pow(1 - s, curvature)
  const slope = Math.pow(1 - s, curvature - 1) * Math.pow(Math.max(1 - a, 1e-9), 1 / curvature - 1)
  const theta = Math.atan(slope)
  const refracted = Math.asin(Math.sin(theta) / ior)
  const bend = Math.tan(theta - refracted)
  table[step] = bend
  if (bend > max) max = bend
 }
 for (let step = 0; step <= steps; step++) table[step] /= max || 1
 table[steps] = 0
 profileCache.set(key, table)
 return table
}

// R/G hold the inward bend, B the rim highlight, alpha the lens coverage. Outside the lens the
// map is transparent and the filter composites it over neutral grey.
function renderLensMap(width: number, height: number): { url: string } | null {
 if (typeof document === 'undefined') return null
 const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
 const w = Math.max(2, Math.round(width * scale))
 const h = Math.max(2, Math.round(height * scale))
 const canvas = document.createElement('canvas')
 canvas.width = w
 canvas.height = h
 const context = canvas.getContext('2d')
 if (!context) return null
 const image = context.createImageData(w, h)
 const pixels = image.data
 const sx = width / w
 const sy = height / h
 const halfWidth = width / 2
 const halfHeight = height / 2
 const radius = Math.max(0, Math.min(height / 2, halfWidth))
 const bezel = Math.max(0.5, LENS.bezel * Math.min(halfWidth, halfHeight))
 const table = profileTable(LENS.curvature, LENS.ior)
 const steps = table.length - 1
 const rimWidth = Math.max(0.5, LENS.specularWidth)
 const aa = Math.max(sx, sy)
 const angle = (LENS.lightAngle * Math.PI) / 180
 const lx = Math.cos(angle)
 const ly = Math.sin(angle)
 const write = (offset: number, red: number, green: number, blue: number, alpha: number) => {
  pixels[offset] = red
  pixels[offset + 1] = green
  pixels[offset + 2] = blue
  pixels[offset + 3] = alpha
 }
 const rimBlue = (rim: number, facing: number) => NEUTRAL + Math.round(127 * Math.min(1, rim * (0.12 + 0.88 * (facing > 0 ? facing : -0.4 * facing))))
 // The rounded rectangle is symmetric in both axes: compute the top-left quadrant and mirror.
 const quadrantWidth = Math.ceil(w / 2)
 const quadrantHeight = Math.ceil(h / 2)
 for (let row = 0; row < quadrantHeight; row++) {
  const y = (row + 0.5) * sy - halfHeight
  for (let column = 0; column < quadrantWidth; column++) {
   const x = (column + 0.5) * sx - halfWidth
   const qx = -x - (halfWidth - radius)
   const qy = -y - (halfHeight - radius)
   const ox = Math.max(qx, 0)
   const oy = Math.max(qy, 0)
   const corner = Math.hypot(ox, oy)
   const distance = corner + Math.min(Math.max(qx, qy), 0) - radius
   const alpha = Math.min(1, Math.max(0, 0.5 - distance / aa))
   if (alpha <= 0) continue
   let nx = 0
   let ny = 0
   if (qx > 0 && qy > 0) {
    nx = ox / corner
    ny = oy / corner
   } else if (qx > qy) {
    nx = 1
   } else {
    ny = 1
   }
   const inset = Math.max(0, -distance)
   const band = inset / bezel
   const bend = band >= 1 ? 0 : table[Math.min(steps, Math.round(band * steps))]
   const bendX = Math.round(127 * bend * nx)
   const bendY = Math.round(127 * bend * ny)
   const crisp = Math.max(0, 1 - inset / rimWidth)
   const glow = Math.max(0, 1 - inset / (rimWidth * 5))
   const rim = LENS.specular * (crisp * crisp + 0.3 * glow * glow)
   const alphaByte = Math.round(alpha * 255)
   const mirrorColumn = w - 1 - column
   const mirrorRow = h - 1 - row
   write((row * w + column) * 4, NEUTRAL + bendX, NEUTRAL + bendY, rimBlue(rim, -nx * lx - ny * ly), alphaByte)
   if (mirrorColumn !== column) write((row * w + mirrorColumn) * 4, NEUTRAL - bendX, NEUTRAL + bendY, rimBlue(rim, nx * lx - ny * ly), alphaByte)
   if (mirrorRow !== row) write((mirrorRow * w + column) * 4, NEUTRAL + bendX, NEUTRAL - bendY, rimBlue(rim, -nx * lx + ny * ly), alphaByte)
   if (mirrorColumn !== column && mirrorRow !== row) write((mirrorRow * w + mirrorColumn) * 4, NEUTRAL - bendX, NEUTRAL - bendY, rimBlue(rim, nx * lx + ny * ly), alphaByte)
  }
 }
 context.putImageData(image, 0, 0)
 return { url: canvas.toDataURL('image/png') }
}

// With primitiveUnits="objectBoundingBox" (the only units WebKit renders) feDisplacementMap's
// `scale` is a fraction of the box, and each engine converts it differently: Blink uses width for
// both axes, WebKit uses width/height per axis, Gecko uses their RMS. Returns the scale that bends
// `reference` px on both axes plus per-axis factors that squeeze the map's channels where WebKit
// would over-bend one axis.
function bendScale(reference: number, width: number, height: number) {
 if (ENGINE === 'webkit') {
  const short = Math.min(width, height)
  return { scale: (2 * reference) / short, squeezeX: short / width, squeezeY: short / height }
 }
 if (ENGINE === 'gecko') return { scale: (2 * reference) / Math.sqrt((width * width + height * height) / 2), squeezeX: 1, squeezeY: 1 }
 return { scale: (2 * reference) / width, squeezeX: 1, squeezeY: 1 }
}

const CHANNELS = [
 '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
 '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
 '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
]

let glassSequence = 0

type LensSize = { width: number; height: number }

export type GlassSwitchOption<T extends string> = { value: T; label: string; ariaLabel: string; icon?: ReactNode }

export function GlassSwitch<T extends string>({ label, identity = 'group', className, value, options, onChange }: {
 label: string
 identity?: 'group' | 'navigation'
 className?: string
 value: T
 options: readonly GlassSwitchOption<T>[]
 onChange: (value: T) => void
}) {
 const lens = useRef<HTMLSpanElement>(null)
 const settleTimers = useRef<number[]>([])
 const requestSequence = useRef(0)
 const baseId = useMemo(() => `glass-lens-${++glassSequence}`, [])
 const [size, setSize] = useState<LensSize | null>(null)
 const [lensMap, setLensMap] = useState<{ url: string } | null>(null)
 const [revision, setRevision] = useState(1)

 useLayoutEffect(() => {
  const element = lens.current
  if (!element) return
  const measure = () => {
   const rect = element.getBoundingClientRect()
   if (rect.width < 1 || rect.height < 1) return
   const next = { width: Math.round(rect.width), height: Math.round(rect.height) }
   setSize(current => current && current.width === next.width && current.height === next.height ? current : next)
  }
  measure()
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(measure)
  observer.observe(element)
  return () => observer.disconnect()
 }, [])

 useLayoutEffect(() => {
  if (!size) return
  const map = renderLensMap(size.width, size.height)
  if (!map) return
  let cancelled = false
  const sequence = ++requestSequence.current
  // feImage decodes data URLs asynchronously; only reference the map once it has decoded so
  // WebKit does not cache a blank filter result for the current filter id.
  const image = new Image()
  image.src = map.url
  const apply = () => {
   if (cancelled || sequence !== requestSequence.current) return
   setLensMap(map)
   setRevision(value => value + 1)
   // WebKit does not repaint when its own copy of the data URL finishes loading, so re-issue
   // the filter id shortly after the swap.
   settleTimers.current.forEach(clearTimeout)
   settleTimers.current = [60, 250].map(delay => window.setTimeout(() => setRevision(value => value + 1), delay))
  }
  image.decode().then(apply, apply)
  return () => { cancelled = true }
 }, [size])

 useLayoutEffect(() => () => { settleTimers.current.forEach(clearTimeout) }, [])

 const index = Math.max(0, options.findIndex(option => option.value === value))
 const radius = size ? size.height / 2 : null
 const lensStyle = {
  '--glass-switch-index': index,
  borderRadius: radius ? `${radius}px` : undefined,
 } as CSSProperties
 const edgeStyle = radius ? { borderRadius: `${radius}px` } : undefined
 const filterId = `${baseId}-v${revision}`
 const filterStyle = size && lensMap ? { filter: `url(#${filterId})` } : undefined
 const bend = size ? bendScale(LENS.refraction, size.width, size.height) : null
 const scales = bend ? [bend.scale, bend.scale * (1 + LENS.chroma / 2), bend.scale * (1 + LENS.chroma)] : null
 const bendMap = ENGINE === 'webkit' ? 'bend' : 'map'
 return <HStack gap={0} className={`glass-switch${className ? ` ${className}` : ''}`} role={identity} aria-label={label}>
  {size && lensMap && bend && scales ? <svg className="glass-switch-defs" width="0" height="0" aria-hidden="true" focusable="false">
   <defs><filter id={filterId} x={0} y={0} width={1} height={1} filterUnits="objectBoundingBox" primitiveUnits="objectBoundingBox" colorInterpolationFilters="sRGB">
    <feFlood floodColor="rgb(128,128,128)" floodOpacity={1} result="neutral"/>
    <feImage href={lensMap.url} xlinkHref={lensMap.url} x={0} y={0} width={1} height={1} preserveAspectRatio="none" result="lensShape"/>
    <feComposite in="lensShape" in2="neutral" operator="over" result="map"/>
    {ENGINE === 'webkit' ? <feColorMatrix in="map" type="matrix" values={`${bend.squeezeX} 0 0 0 ${(1 - bend.squeezeX) / 2}  0 ${bend.squeezeY} 0 0 ${(1 - bend.squeezeY) / 2}  0 0 1 0 0  0 0 0 1 0`} result="bend"/> : null}
    <feDisplacementMap in="SourceGraphic" in2={bendMap} scale={scales[0]} xChannelSelector="R" yChannelSelector="G" result="shiftRed"/>
    <feColorMatrix in="shiftRed" type="matrix" values={CHANNELS[0]} result="onlyRed"/>
    <feDisplacementMap in="SourceGraphic" in2={bendMap} scale={scales[1]} xChannelSelector="R" yChannelSelector="G" result="shiftGreen"/>
    <feColorMatrix in="shiftGreen" type="matrix" values={CHANNELS[1]} result="onlyGreen"/>
    <feDisplacementMap in="SourceGraphic" in2={bendMap} scale={scales[2]} xChannelSelector="R" yChannelSelector="G" result="shiftBlue"/>
    <feColorMatrix in="shiftBlue" type="matrix" values={CHANNELS[2]} result="onlyBlue"/>
    <feComposite in="onlyRed" in2="onlyGreen" operator="arithmetic" k2={1} k3={1} result="refractedRedGreen"/>
    <feComposite in="refractedRedGreen" in2="onlyBlue" operator="arithmetic" k2={1} k3={1} result="refracted"/>
    <feColorMatrix in="map" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 2 0 -1" result="rim"/>
    <feComposite in="rim" in2="refracted" operator="arithmetic" k2={1} k3={1} result="lit"/>
    <feComposite in="lit" in2="lensShape" operator="in" result="lensClip"/>
    <feComposite in="SourceGraphic" in2="lensShape" operator="out" result="outside"/>
    <feComposite in="lensClip" in2="outside" operator="over"/>
   </filter></defs>
  </svg> : null}
  <span ref={lens} className="glass-switch-lens" style={lensStyle} aria-hidden="true">
   <span className="glass-switch-refraction" style={filterStyle}>
    <span className="glass-switch-fill" style={edgeStyle}/>
   </span>
   <span className="glass-switch-sheen"/>
  </span>
  <HStack gap={0} className="glass-switch-options">
   {options.map(option => <button type="button" key={option.value} className="glass-switch-option" aria-label={option.ariaLabel} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.icon}<span className="glass-switch-label">{option.label}</span></button>)}
  </HStack>
 </HStack>
}
