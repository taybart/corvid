// QR Code Generator for TypeScript
// Based on the original JavaScript implementation by Kazuhiko Arase
// Modernized with ES6 syntax and TypeScript types

import { encode } from './qr-generator'
import { QRErrorCorrectLevel } from './qr-utils'
import { el } from '../dom.ts'

export interface QRCodeConfig {
  text: string
  /** width and height of the code in css pixels, including the quiet zone (default 200) */
  size?: number
  fill?: string | GradientFill
  /** null for transparent (default '#fff') */
  background?: string | null
  ecLevel?: 'L' | 'M' | 'Q' | 'H'
  minVersion?: number
  maxVersion?: number
  /** corner rounding, 0 to 0.5 modules (default 0.5) */
  radius?: number
  /** margin in whole modules, scanners expect at least 4 (default 4) */
  quiet?: number
  /** offset in css pixels, the canvas grows to fit */
  left?: number
  top?: number
  /** canvas pixels per css pixel (default devicePixelRatio) */
  scale?: number
  /** accessible name for the canvas (default 'QR code') */
  label?: string
}

export interface GradientFill {
  type: 'linear-gradient' | 'radial-gradient'
  /** fractions of size: [x0, y0, x1, y1] or [x0, y0, r0, x1, y1, r1] */
  position: number[]
  colorStops: [number, string][]
}

export interface QRCode {
  text: string
  level: string
  version: number
  moduleCount: number
  isDark: (row: number, col: number) => boolean
}

type Settings = Required<QRCodeConfig>

// canvases we created, so rendering into the same element again redraws
const rendered = new WeakMap<HTMLElement, HTMLCanvasElement>()

export class QR {
  /**
   * Draw a QR code on a canvas, or on a new canvas inside any other element.
   * Rendering into the same element again replaces the previous code. Throws if
   * the text does not fit or the config is invalid.
   */
  static render(config: QRCodeConfig, element: el | HTMLElement | HTMLCanvasElement): void {
    const target = element instanceof el ? element.el : element
    if (!target) {
      const query = element instanceof el ? element.query : ''
      throw new Error(`no element to render QR code into: ${query}`)
    }

    const settings = this.getSettings(config)
    // before touching the page, so a failure leaves the last code in place
    const qr = this.createMinQRCode(settings)

    if (target instanceof HTMLCanvasElement) {
      this.drawOnCanvas(target, qr, settings)
      return
    }

    let canvas = rendered.get(target)
    if (canvas?.parentNode !== target) {
      canvas = document.createElement('canvas')
    }
    this.drawOnCanvas(canvas, qr, settings)
    if (canvas.parentNode !== target) {
      target.appendChild(canvas)
      rendered.set(target, canvas)
    }
  }

  private static getSettings(config: QRCodeConfig): Settings {
    // an explicit undefined means "use the default"
    const given = Object.fromEntries(
      Object.entries(config).filter(([, value]) => value !== undefined),
    ) as unknown as QRCodeConfig

    const settings: Settings = {
      minVersion: 1,
      maxVersion: 40,
      ecLevel: 'L',
      left: 0,
      top: 0,
      size: 200,
      fill: '#000',
      background: '#fff',
      radius: 0.5,
      quiet: 4,
      scale: globalThis.devicePixelRatio || 1,
      label: 'QR code',
      ...given,
    }

    if (typeof settings.text !== 'string') {
      throw new Error('QR code text must be a string')
    }
    if (!Object.hasOwn(QRErrorCorrectLevel, settings.ecLevel)) {
      throw new Error(`bad QR code ecLevel: ${settings.ecLevel}`)
    }
    settings.quiet = Math.max(0, Math.round(settings.quiet))
    return settings
  }

  private static createMinQRCode({
    text,
    ecLevel,
    minVersion,
    maxVersion,
    quiet,
  }: Settings): QRCode {
    maxVersion = Math.min(40, maxVersion)

    const bytes = new TextEncoder().encode(text)

    for (let version = Math.max(1, minVersion); version <= maxVersion; version++) {
      const modules = encode(bytes, version, ecLevel)
      if (!modules) continue

      const count = modules.length
      return {
        text,
        level: ecLevel,
        version,
        moduleCount: count + 2 * quiet,
        isDark: (row, col) => {
          row -= quiet
          col -= quiet
          return row >= 0 && row < count && col >= 0 && col < count && modules[row][col]
        },
      }
    }
    throw new Error(`text does not fit in a QR code (ecLevel ${ecLevel}, version <= ${maxVersion})`)
  }

  private static drawModuleRoundedDark(
    ctx: CanvasRenderingContext2D,
    l: number,
    t: number,
    r: number,
    b: number,
    rad: number,
    nw: boolean,
    ne: boolean,
    se: boolean,
    sw: boolean,
  ): void {
    if (nw) {
      ctx.moveTo(l + rad, t)
    } else {
      ctx.moveTo(l, t)
    }

    const lal = (
      b: boolean,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      r0: number,
      r1: number,
    ) => {
      if (b) {
        ctx.lineTo(x0 + r0, y0 + r1)
        ctx.arcTo(x0, y0, x1, y1, rad)
      } else {
        ctx.lineTo(x0, y0)
      }
    }

    lal(ne, r, t, r, b, -rad, 0)
    lal(se, r, b, l, b, 0, -rad)
    lal(sw, l, b, l, t, rad, 0)
    lal(nw, l, t, r, t, 0, rad)
  }

  private static drawModuleRoundedLight(
    ctx: CanvasRenderingContext2D,
    l: number,
    t: number,
    r: number,
    b: number,
    rad: number,
    nw: boolean,
    ne: boolean,
    se: boolean,
    sw: boolean,
  ): void {
    const mlla = (x: number, y: number, r0: number, r1: number) => {
      ctx.moveTo(x + r0, y)
      ctx.lineTo(x, y)
      ctx.lineTo(x, y + r1)
      ctx.arcTo(x, y, x + r0, y, rad)
    }

    if (nw) mlla(l, t, rad, rad)
    if (ne) mlla(r, t, -rad, rad)
    if (se) mlla(r, b, -rad, -rad)
    if (sw) mlla(l, b, rad, -rad)
  }

  private static drawModuleRounded(
    qr: QRCode,
    context: CanvasRenderingContext2D,
    rounding: number,
    left: number,
    top: number,
    width: number,
    row: number,
    col: number,
  ): void {
    const isDark = qr.isDark
    const right = left + width
    const bottom = top + width
    const rowT = row - 1
    const rowB = row + 1
    const colL = col - 1
    const colR = col + 1
    const radius = Math.floor(Math.min(0.5, Math.max(0, rounding)) * width)
    const center = isDark(row, col)
    const northwest = isDark(rowT, colL)
    const north = isDark(rowT, col)
    const northeast = isDark(rowT, colR)
    const east = isDark(row, colR)
    const southeast = isDark(rowB, colR)
    const south = isDark(rowB, col)
    const southwest = isDark(rowB, colL)
    const west = isDark(row, colL)

    if (center) {
      this.drawModuleRoundedDark(
        context,
        left,
        top,
        right,
        bottom,
        radius,
        !north && !west,
        !north && !east,
        !south && !east,
        !south && !west,
      )
    } else {
      this.drawModuleRoundedLight(
        context,
        left,
        top,
        right,
        bottom,
        radius,
        north && west && northwest,
        north && east && northeast,
        south && east && southeast,
        south && west && southwest,
      )
    }
  }

  private static drawModules(
    qr: QRCode,
    context: CanvasRenderingContext2D,
    settings: Settings,
  ): void {
    const { left, top, scale } = settings
    const size = Math.round(settings.size * scale)
    // whole pixels per module keeps every module the same size, what's left
    // over is split between the margins
    const moduleSize = Math.floor(size / qr.moduleCount)
    const margin = Math.floor((size - moduleSize * qr.moduleCount) / 2)
    const x = Math.round(left * scale) + margin
    const y = Math.round(top * scale) + margin

    context.beginPath()
    for (let row = 0; row < qr.moduleCount; row++) {
      for (let col = 0; col < qr.moduleCount; col++) {
        const l = x + col * moduleSize
        const t = y + row * moduleSize
        this.drawModuleRounded(qr, context, settings.radius, l, t, moduleSize, row, col)
      }
    }

    context.fillStyle = this.getFill(context, settings)
    context.fill()
  }

  private static getFill(
    context: CanvasRenderingContext2D,
    { fill, left, top, size, scale }: Settings,
  ): string | CanvasGradient {
    if (typeof fill === 'string') return fill

    const x = (n: number) => (left + n * size) * scale
    const y = (n: number) => (top + n * size) * scale
    const p = fill.position
    let gradient: CanvasGradient

    if (fill.type === 'linear-gradient') {
      gradient = context.createLinearGradient(x(p[0]), y(p[1]), x(p[2]), y(p[3]))
    } else if (fill.type === 'radial-gradient') {
      const r = (n: number) => n * size * scale
      gradient = context.createRadialGradient(x(p[0]), y(p[1]), r(p[2]), x(p[3]), y(p[4]), r(p[5]))
    } else {
      throw new Error('Unsupported fill')
    }

    for (const [offset, color] of fill.colorStops) {
      gradient.addColorStop(offset, color)
    }
    return gradient
  }

  private static drawOnCanvas(canvas: HTMLCanvasElement, qr: QRCode, settings: Settings): void {
    const { left, top, size, scale, background, label } = settings
    const pixels = Math.round(size * scale)
    if (!(pixels >= qr.moduleCount)) {
      throw new Error(`QR code needs at least ${qr.moduleCount} pixels, size is ${pixels}`)
    }

    // setting the width also clears the canvas
    canvas.width = Math.round(left * scale) + pixels
    canvas.height = Math.round(top * scale) + pixels
    if (scale !== 1) {
      canvas.style.width = `${canvas.width / scale}px`
      canvas.style.height = `${canvas.height / scale}px`
    }
    canvas.setAttribute('role', 'img')
    if (settings.label !== 'QR code' || !canvas.hasAttribute('aria-label')) {
      canvas.setAttribute('aria-label', label)
    }

    const context = canvas.getContext('2d')!
    if (background) {
      context.fillStyle = background
      context.fillRect(Math.round(left * scale), Math.round(top * scale), pixels, pixels)
    }
    this.drawModules(qr, context, settings)
  }
}

// Default export for standalone usage
export default QR
