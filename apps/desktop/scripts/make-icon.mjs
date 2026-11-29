#!/usr/bin/env node
/**
 * Draws the app icon (build/icon.png, 512×512): a rounded square with the
 * accent gradient and a white check mark. electron-builder derives the .ico
 * from it. Pure Node (zlib), so packaging needs no image tools.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const SIZE = 512
const SS = 4 // supersampling per axis
const RADIUS = 116
const FROM = [58, 91, 217] // #3a5bd9
const TO = [139, 92, 246] // #8b5cf6
const CHECK = [
  [150, 268],
  [226, 344],
  [366, 186],
]
const STROKE = 30 // half width

function insideRoundedSquare(x, y) {
  const cx = Math.min(Math.max(x, RADIUS), SIZE - RADIUS)
  const cy = Math.min(Math.max(y, RADIUS), SIZE - RADIUS)
  return (x - cx) ** 2 + (y - cy) ** 2 <= RADIUS ** 2
}

function distanceToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax
  const dy = by - ay
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function onCheck(x, y) {
  for (let i = 0; i < CHECK.length - 1; i++) if (distanceToSegment(x, y, CHECK[i], CHECK[i + 1]) <= STROKE) return true
  return false
}

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE)
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0 // filter: none
  for (let x = 0; x < SIZE; x++) {
    let cover = 0
    let white = 0
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS
        const py = y + (sy + 0.5) / SS
        if (!insideRoundedSquare(px, py)) continue
        cover++
        if (onCheck(px, py)) white++
      }
    }
    const n = SS * SS
    const t = (x + y) / (2 * SIZE)
    const base = FROM.map((c, i) => c + (TO[i] - c) * t)
    const w = cover ? white / cover : 0
    const o = y * (SIZE * 4 + 1) + 1 + x * 4
    for (let i = 0; i < 3; i++) raw[o + i] = Math.round(base[i] * (1 - w) + 255 * w)
    raw[o + 3] = Math.round((cover / n) * 255)
  }
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(SIZE, 0)
ihdr.writeUInt32BE(SIZE, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 6 // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
])

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.png')
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, png)
console.log(`wrote ${out} (${png.length} bytes)`)
