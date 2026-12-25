// QR code tables and math

/** format bits for each error correction level, also the index into the tables below */
export const QRErrorCorrectLevel = { M: 0, L: 1, H: 2, Q: 3 } as const

// error correction bytes per block for versions 1 to 40, one base 36 digit each
const EC_BYTES = [
  'agqiogimmqummoossqqqqsssssssssssssssssss',
  '7afkqikouikoqumosussssuuqsuuuuuuuuuuuuuu',
  'hsmgmsqqososmooussqsuouuuuuuuuuuuuuuuuuu',
  'dmiqioimkosqokuossqusuuuusuuuuuuuuuuuuuu',
]

// number of blocks for versions 1 to 40
// prettier-ignore
const BLOCK_COUNTS = [
  [
    1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25,
    26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
  ],
  [
    1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15,
    16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
  ],
  [
    1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37,
    40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81,
  ],
  [
    1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34,
    35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68,
  ],
]

/** codewords that fit in a version, data and error correction together */
function totalCodewords(version: number): number {
  let bits = (16 * version + 128) * version + 64
  if (version > 1) {
    const align = Math.floor(version / 7) + 2
    bits -= (25 * align - 10) * align - 55
    if (version > 6) bits -= 36
  }
  return bits >> 3
}

/** data bytes in each block (short blocks first), and error correction bytes per block */
export function getBlocks(version: number, level: number): { sizes: number[]; ecBytes: number } {
  const total = totalCodewords(version)
  const count = BLOCK_COUNTS[level][version - 1]
  const ecBytes = Number.parseInt(EC_BYTES[level][version - 1], 36)
  const sizes = Array.from(
    { length: count },
    // the remainder goes to the last blocks, one byte each
    (_, i) => Math.floor(total / count) - ecBytes + (i >= count - (total % count) ? 1 : 0),
  )
  return { sizes, ecBytes }
}

/** centers of the alignment patterns, on both axes */
export function getAlignment(version: number): number[] {
  if (version < 2) return []
  const count = Math.floor(version / 7) + 2
  const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2
  const last = version * 4 + 10
  return Array.from({ length: count }, (_, i) => (i ? last - (count - 1 - i) * step : 6))
}

/** append the BCH remainder of data, bits is the degree of the generator */
export function bch(data: number, generator: number, bits: number): number {
  let rem = data
  for (let i = 0; i < bits; i++) {
    rem = (rem << 1) ^ ((rem >> (bits - 1)) * generator)
  }
  return (data << bits) | rem
}

// powers and logs in GF(256)
const EXP: number[] = []
const LOG: number[] = []
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x
  LOG[x] = i
  x = (x << 1) ^ ((x >> 7) * 0x11d)
}

const multiply = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0)

/** generator polynomial for count error correction bytes, without the leading 1 */
export function reedSolomonGenerator(count: number): number[] {
  let poly = [1]
  for (let i = 0; i < count; i++) {
    // times (x + 2^i)
    poly = [...poly, 0].map((n, j) => n ^ multiply(poly[j - 1] ?? 0, EXP[i]))
  }
  return poly.slice(1)
}

/** error correction bytes for a block of data */
export function reedSolomon(data: number[], generator: number[]): number[] {
  let rem = generator.map(() => 0)
  for (const byte of data) {
    const factor = byte ^ rem[0]
    rem = generator.map((n, i) => (rem[i + 1] ?? 0) ^ multiply(n, factor))
  }
  return rem
}

export const MASKS: ((row: number, col: number) => boolean)[] = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
]

/** how hard a code is to scan, lower is better */
export function getPenalty(modules: boolean[][]): number {
  const size = modules.length
  let penalty = 0
  let darkCount = 0

  // dark, light, 3 dark, light, dark looks like a finder pattern
  const isFinder = (at: (i: number) => boolean) =>
    at(0) && !at(1) && at(2) && at(3) && at(4) && !at(5) && at(6)

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const dark = modules[row][col]
      if (dark) darkCount++

      // surrounded by the same color
      let same = -1 // the loop counts the module itself
      for (let r = row - 1; r <= row + 1; r++) {
        for (let c = col - 1; c <= col + 1; c++) {
          if (modules[r]?.[c] === dark) same++
        }
      }
      if (same > 5) penalty += same - 2

      // 2x2 block of one color
      if (
        modules[row][col + 1] === dark &&
        modules[row + 1]?.[col] === dark &&
        modules[row + 1][col + 1] === dark
      ) {
        penalty += 3
      }

      if (isFinder((i) => modules[row][col + i])) penalty += 40
      if (isFinder((i) => modules[row + i]?.[col])) penalty += 40
    }
  }

  // uneven mix of dark and light
  return penalty + Math.abs((100 * darkCount) / size / size - 50) * 2
}
