// QR code encoder (byte mode only)
// Based on the original JavaScript implementation by Kazuhiko Arase

import {
  bch,
  getAlignment,
  getBlocks,
  getPenalty,
  MASKS,
  QRErrorCorrectLevel,
  reedSolomon,
  reedSolomonGenerator,
} from './qr-utils'

export type ECLevel = keyof typeof QRErrorCorrectLevel

/**
 * Encode bytes as a grid of modules, true is dark. Returns null if they do not
 * fit in the version.
 */
export function encode(bytes: Uint8Array, version: number, ecLevel: ECLevel): boolean[][] | null {
  const level = QRErrorCorrectLevel[ecLevel]
  const codewords = getCodewords(bytes, version, level)
  if (!codewords) return null

  const base = getFunctionPatterns(version)
  let best: boolean[][] = []
  let bestMask = 0
  let bestPenalty = Infinity
  MASKS.forEach((mask, i) => {
    const modules = placeData(base, codewords, mask)
    const penalty = getPenalty(modules)
    if (penalty < bestPenalty) {
      best = modules
      bestMask = i
      bestPenalty = penalty
    }
  })

  placeInfo(best, version, (level << 3) | bestMask)
  return best
}

/** data and error correction bytes, in the order they are drawn */
function getCodewords(bytes: Uint8Array, version: number, level: number): number[] | null {
  const { sizes, ecBytes } = getBlocks(version, level)
  const capacity = sizes.reduce((a, b) => a + b)
  const length = bytes.length

  // the 4 bit mode shifts everything after it by half a byte, and the 4 bit
  // terminator fills in the last half
  const data: number[] = []
  let half = 4 // byte mode
  for (const byte of [...(version < 10 ? [] : [length >> 8]), length & 0xff, ...bytes, 0]) {
    data.push((half << 4) | (byte >> 4))
    half = byte & 0xf
  }
  if (data.length > capacity || (version < 10 && length > 0xff)) return null
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad)

  const generator = reedSolomonGenerator(ecBytes)
  let offset = 0
  const blocks = sizes.map((size) => data.slice(offset, (offset += size)))
  const ecBlocks = blocks.map((block) => reedSolomon(block, generator))
  return [...interleave(blocks), ...interleave(ecBlocks)]
}

/** first byte of every block, then the second of every block, ... */
function interleave(blocks: number[][]): number[] {
  // the last block is always (one of) the longest
  return blocks[blocks.length - 1].flatMap((_, i) =>
    blocks.filter((block) => i < block.length).map((block) => block[i]),
  )
}

/** everything that isn't data, undefined where data goes */
function getFunctionPatterns(version: number): (boolean | undefined)[][] {
  const size = version * 4 + 17
  const modules = Array.from({ length: size }, () => new Array<boolean | undefined>(size))

  // concentric squares: ring is the distance from the center
  const square = (row: number, col: number, radius: number, isDark: (ring: number) => boolean) => {
    for (let r = -radius; r <= radius; r++) {
      for (let c = -radius; c <= radius; c++) {
        if (modules[row + r] && col + c >= 0 && col + c < size) {
          modules[row + r][col + c] = isDark(Math.max(Math.abs(r), Math.abs(c)))
        }
      }
    }
  }

  // finders, with their light border
  for (const [row, col] of [
    [3, 3],
    [3, size - 4],
    [size - 4, 3],
  ]) {
    square(row, col, 4, (ring) => ring !== 2 && ring !== 4)
  }

  const alignment = getAlignment(version)
  for (const row of alignment) {
    for (const col of alignment) {
      if (modules[row][col] === undefined) square(row, col, 2, (ring) => ring !== 1)
    }
  }

  // timing
  for (let i = 8; i < size - 8; i++) {
    modules[i][6] ??= i % 2 === 0
    modules[6][i] ??= i % 2 === 0
  }

  // reserve the space, masks are scored with it light
  placeInfo(modules)
  return modules
}

/** version and format info, or all light if format is not given */
function placeInfo(modules: (boolean | undefined)[][], version?: number, format?: number): void {
  const size = modules.length
  const blank = format === undefined

  if (size >= 45) {
    const bits = blank ? 0 : bch(version!, 0x1f25, 12)
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3)
      const b = (i % 3) + size - 11
      modules[a][b] = modules[b][a] = ((bits >> i) & 1) === 1
    }
  }

  const bits = blank ? 0 : bch(format, 0x537, 10) ^ 0x5412
  for (let i = 0; i < 15; i++) {
    const dark = ((bits >> i) & 1) === 1
    modules[i < 6 ? i : i < 8 ? i + 1 : size - 15 + i][8] = dark
    modules[8][i < 8 ? size - i - 1 : i < 9 ? 15 - i : 14 - i] = dark
  }
  modules[size - 8][8] = !blank
}

/** a copy of base with the masked data filled in, zigzagging up from the bottom right */
function placeData(
  base: (boolean | undefined)[][],
  codewords: number[],
  mask: (row: number, col: number) => boolean,
): boolean[][] {
  const size = base.length
  const modules = base.map((row) => [...row])
  let bit = 0
  let up = true

  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right-- // timing column
    for (let i = 0; i < size; i++) {
      const row = up ? size - 1 - i : i
      for (const col of [right, right - 1]) {
        if (modules[row][col] !== undefined) continue
        const dark = ((codewords[bit >> 3] >> (7 - (bit & 7))) & 1) === 1
        modules[row][col] = dark !== mask(row, col)
        bit++
      }
    }
    up = !up
  }
  return modules as boolean[][]
}
