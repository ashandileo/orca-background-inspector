import { open, stat } from 'node:fs/promises'

const CHUNK = 1024 * 1024
const NEWLINE = 10

/** Reads a growing JSONL file, handing over only the lines added since the last read. */
export class LineTail {
  private offset = -1
  private carry: Buffer[] = []
  private skipFirst = false

  constructor(
    readonly path: string,
    private readonly onLine: (line: string) => void,
    private readonly onReset: () => void,
    /** A first read starts at most this far from the end. */
    private readonly maxInitial = Number.POSITIVE_INFINITY
  ) {}

  async read(): Promise<void> {
    const size = await stat(this.path).then((s) => s.size, () => -1)
    if (size < 0 || size === this.offset) return
    if (this.offset < 0 || size < this.offset) {
      if (this.offset >= 0) this.onReset()
      this.offset = Math.max(0, size - this.maxInitial)
      this.skipFirst = this.offset > 0
      this.carry = []
    }
    const file = await open(this.path, 'r')
    try {
      while (this.offset < size) {
        const buffer = Buffer.allocUnsafe(Math.min(CHUNK, size - this.offset))
        const { bytesRead } = await file.read(buffer, 0, buffer.length, this.offset)
        if (bytesRead === 0) break
        this.offset += bytesRead
        this.take(buffer.subarray(0, bytesRead))
      }
    } finally {
      await file.close()
    }
  }

  private take(chunk: Buffer): void {
    let from = 0
    for (let at = chunk.indexOf(NEWLINE); at >= 0; at = chunk.indexOf(NEWLINE, from)) {
      this.carry.push(chunk.subarray(from, at))
      const line = Buffer.concat(this.carry).toString('utf8')
      this.carry = []
      from = at + 1
      if (this.skipFirst) this.skipFirst = false
      else if (line) this.onLine(line)
    }
    if (from < chunk.length) this.carry.push(chunk.subarray(from))
  }
}

/** The last `bytes` of a file as text, or null when it cannot be read. */
export async function readEnd(path: string, bytes: number): Promise<string | null> {
  try {
    const file = await open(path, 'r')
    try {
      const { size } = await file.stat()
      const from = Math.max(0, size - bytes)
      const buffer = Buffer.alloc(size - from)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, from)
      const text = buffer.subarray(0, bytesRead).toString('utf8')
      return from > 0 ? `…${text.slice(text.indexOf('\n') + 1)}` : text
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}
