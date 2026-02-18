import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true })
}

// CRC32 implementation for PNG chunks.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  const crcVal = crc32(Buffer.concat([typeBuf, data]))
  crcBuf.writeUInt32BE(crcVal, 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function makePngRgba256() {
  const width = 256
  const height = 256
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)

  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1)
    raw[rowOff] = 0 // filter type 0
    for (let x = 0; x < width; x++) {
      const i = rowOff + 1 + x * 4
      // Simple blue->teal gradient.
      const r = Math.max(0, Math.min(255, Math.floor((x / 255) * 40)))
      const g = Math.max(0, Math.min(255, Math.floor((y / 255) * 160 + 30)))
      const b = Math.max(0, Math.min(255, Math.floor(180 - (y / 255) * 80)))
      raw[i + 0] = r
      raw[i + 1] = g
      raw[i + 2] = b
      raw[i + 3] = 255
    }
  }

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const idatData = zlib.deflateSync(raw)
  const png = Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idatData),
    chunk('IEND', Buffer.alloc(0)),
  ])

  return png
}

function makeIcoWithPng(png) {
  // ICO header
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type=icon
  header.writeUInt16LE(1, 4) // count

  const dir = Buffer.alloc(16)
  dir[0] = 0 // width=256
  dir[1] = 0 // height=256
  dir[2] = 0 // color count
  dir[3] = 0 // reserved
  dir.writeUInt16LE(1, 4) // planes
  dir.writeUInt16LE(32, 6) // bit count
  dir.writeUInt32LE(png.length, 8) // bytes
  dir.writeUInt32LE(6 + 16, 12) // offset

  return Buffer.concat([header, dir, png])
}

function main() {
  const repoRoot = process.cwd()
  const buildDir = path.join(repoRoot, 'build')
  ensureDir(buildDir)

  const png = makePngRgba256()
  const ico = makeIcoWithPng(png)

  fs.writeFileSync(path.join(buildDir, 'icon.png'), png)
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico)

  process.stdout.write('Generated build icons:\n')
  process.stdout.write('- build/icon.png\n')
  process.stdout.write('- build/icon.ico\n')
}

main()
