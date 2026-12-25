import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { el } from '../dom'
import { QR } from './index'
import { type ECLevel, encode } from './qr-generator'

describe('encode', () => {
  // hashes of the same codes made with the `qrcode` npm package
  it.each<[string, number, ECLevel, string]>([
    ['https://example.com', 2, 'L', '2b491f4b7b4a9a70'],
    ['héllo 🎉 日本', 3, 'M', 'fe549bc631cab2ea'],
    ['a'.repeat(80), 7, 'Q', '2c31848e341776ff'],
    ['b'.repeat(180), 14, 'H', 'e54eeaa83d52c81d'],
    ['c'.repeat(2953), 40, 'L', '22d4ae0d07997c27'],
  ])('matches the reference encoder (%#)', (text, version, level, hash) => {
    const modules = encode(new TextEncoder().encode(text), version, level)!
    const bits = modules
      .flat()
      .map((dark) => (dark ? 1 : 0))
      .join('')
    expect(createHash('sha256').update(bits).digest('hex').slice(0, 16)).toBe(hash)
  })
})

describe('QR.render', () => {
  // happy-dom has no 2d context
  const context = {
    fillStyle: '' as unknown,
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arcTo: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  }
  const text = 'https://example.com' // version 2, 25 modules, 33 with the margin
  let div: HTMLElement

  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as any)
    div = document.createElement('div')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  const inkBounds = () => {
    const calls = [...context.moveTo.mock.calls, ...context.lineTo.mock.calls]
    const xs = calls.map(([x]) => x)
    return [Math.min(...xs), Math.max(...xs)]
  }

  it('throws instead of drawing a blank code', () => {
    expect(() => QR.render({ text: 'a'.repeat(2954) }, div)).toThrow('does not fit')
    expect(() => QR.render({ text, maxVersion: 1 }, div)).toThrow('does not fit')
    expect(() => QR.render({ text, ecLevel: 'X' as any }, div)).toThrow('ecLevel')
    expect(() => QR.render({} as any, div)).toThrow('must be a string')
    expect(() => QR.render({ text, size: 20 }, div)).toThrow('at least 33 pixels')
    expect(div.children.length).toBe(0)
  })

  it('defaults to a white background and a 4 module margin', () => {
    QR.render({ text, scale: 1 }, div)
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 200, 200)
    // 6px modules, 1px left over on each side
    expect(inkBounds()).toEqual([25, 175])
  })

  it('has no background when it is null', () => {
    QR.render({ text, background: null }, div)
    expect(context.fillRect).not.toHaveBeenCalled()
  })

  it('treats undefined options as unset', () => {
    QR.render(
      { text, scale: 1, size: undefined, fill: undefined, radius: undefined, ecLevel: undefined },
      div,
    )
    expect(div.querySelector('canvas')!.width).toBe(200)
    expect(context.fillStyle).toBe('#000')
    expect(inkBounds()).toEqual([25, 175])
  })

  it('rounds a fractional quiet zone', () => {
    expect(() => QR.render({ text, quiet: 0.5 }, div)).not.toThrow()
  })

  it('grows the canvas to fit an offset, and moves gradients with it', () => {
    const fill = {
      type: 'linear-gradient' as const,
      position: [0, 0, 1, 1],
      colorStops: [[0, '#000']] as [number, string][],
    }
    QR.render({ text, scale: 1, left: 40, top: 10, fill }, div)
    const canvas = div.querySelector('canvas')!
    expect([canvas.width, canvas.height]).toEqual([240, 210])
    expect(context.createLinearGradient).toHaveBeenCalledWith(40, 10, 240, 210)
  })

  it('draws more pixels at the same css size on hidpi screens', () => {
    QR.render({ text, scale: 2 }, div)
    const canvas = div.querySelector('canvas')!
    expect(canvas.width).toBe(400)
    expect(canvas.style.width).toBe('200px')
  })

  it('draws on a canvas wrapped in el', () => {
    const canvas = document.createElement('canvas')
    QR.render({ text, scale: 1 }, new el(canvas))
    expect(canvas.width).toBe(200)
    expect(canvas.children.length).toBe(0)
    expect(context.fill).toHaveBeenCalled()
  })

  it('names the query when el matched nothing', () => {
    expect(() => QR.render({ text }, new el('#nope'))).toThrow('#nope')
  })

  it('replaces the code when rendering into the same element', () => {
    QR.render({ text }, div)
    QR.render({ text: 'other' }, div)
    expect(div.querySelectorAll('canvas').length).toBe(1)
    div.innerHTML = ''
    QR.render({ text }, div)
    expect(div.querySelectorAll('canvas').length).toBe(1)
  })

  it('labels the canvas', () => {
    QR.render({ text, label: 'Join link' }, div)
    const canvas = div.querySelector('canvas')!
    expect(canvas.getAttribute('role')).toBe('img')
    expect(canvas.getAttribute('aria-label')).toBe('Join link')
  })
})
