'use strict'
const fs = require('fs')
const path = require('path')
const t = require('tap')
const writeFileAtomic = require('..')

// Make every write stop after 5 bytes, and fail once `room` bytes are written,
// as on a disk that is nearly full. This patches the real fs because
// fs.writeFile and fs.writeFileSync call fs.write and fs.writeSync.
function shortWrites (t, room = Infinity) {
  const { write, writeSync } = fs
  t.teardown(() => Object.assign(fs, { write, writeSync }))

  fs.writeSync = (fd, data, ...args) => {
    if (typeof data === 'string') {
      const [position, encoding] = args
      data = Buffer.from(data, encoding)
      args = [0, data.length, position]
    }
    const [offset, length, position] = args
    if (room === 0) {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    }
    const written = writeSync(fd, data, offset, Math.min(length, room, 5), position)
    room -= written
    return written
  }
  fs.write = (fd, data, ...args) => {
    const cb = args.pop()
    let written
    try {
      written = fs.writeSync(fd, data, ...args)
    } catch (err) {
      return process.nextTick(cb, err)
    }
    process.nextTick(cb, null, written)
  }
}

// the euro sign is 3 bytes in utf8 and 2 in utf16le, so 5 bytes cut it in both
const euros = '\u20ac'.repeat(10)
const shortWriteData = {
  buffer: [Buffer.from(euros), 'utf8'],
  'utf8 string': [euros, 'utf8'],
  'utf16le string': [euros, 'utf16le'],
}

for (const [name, [data, encoding]] of Object.entries(shortWriteData)) {
  t.test(`completes short writes, ${name} (async)`, async t => {
    const file = path.join(t.testdir(), 'file')
    shortWrites(t)
    await writeFileAtomic(file, data, { encoding })
    t.equal(fs.readFileSync(file, encoding), euros, 'content ok')
  })

  // fs.writeFileSync writes utf8 strings without calling fs.writeSync, so a
  // short write cannot be simulated for that one
  const syncTitle = name === 'utf8 string' ? 'writes the whole string' : 'completes short writes'
  t.test(`${syncTitle}, ${name} (sync)`, async t => {
    const file = path.join(t.testdir(), 'file')
    shortWrites(t)
    writeFileAtomic.sync(file, data, { encoding })
    t.equal(fs.readFileSync(file, encoding), euros, 'content ok')
  })

  t.test(`keeps the old file if a write fails half way, ${name} (async)`, async t => {
    const dir = t.testdir({ file: '42' })
    const file = path.join(dir, 'file')
    shortWrites(t, 13)
    await t.rejects(writeFileAtomic(file, data, { encoding }), { code: 'ENOSPC' })
    t.equal(fs.readFileSync(file, 'utf8'), '42', 'old content is still there')
    t.strictSame(fs.readdirSync(dir), ['file'], 'temporary file is removed')
  })

  if (name !== 'utf8 string') {
    t.test(`keeps the old file if a write fails half way, ${name} (sync)`, async t => {
      const dir = t.testdir({ file: '42' })
      const file = path.join(dir, 'file')
      shortWrites(t, 13)
      t.throws(() => writeFileAtomic.sync(file, data, { encoding }), { code: 'ENOSPC' })
      t.equal(fs.readFileSync(file, 'utf8'), '42', 'old content is still there')
      t.strictSame(fs.readdirSync(dir), ['file'], 'temporary file is removed')
    })
  }
}

// elements of 2 bytes, so the length of the array is not its size in bytes
const typedArrays = {
  Uint16Array: new Uint16Array([0x1234, 0x5678]),
  'Uint16Array that starts inside its buffer':
    new Uint16Array([0x1111, 0x1234, 0x5678, 0x2222]).subarray(1, 3),
}

for (const [name, data] of Object.entries(typedArrays)) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)

  t.test(`writes all bytes, ${name} (async)`, async t => {
    const file = path.join(t.testdir(), 'file')
    await writeFileAtomic(file, data)
    t.same(fs.readFileSync(file), bytes, 'content ok')
  })

  t.test(`writes all bytes, ${name} (sync)`, async t => {
    const file = path.join(t.testdir(), 'file')
    writeFileAtomic.sync(file, data)
    t.same(fs.readFileSync(file), bytes, 'content ok')
  })
}
