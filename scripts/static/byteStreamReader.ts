// Keep only the unread tail of the current chunk. A large split record is copied once.
export class ByteStreamReader {
  private readonly iterator: AsyncIterator<Uint8Array>;
  private buffer: Buffer = Buffer.alloc(0);

  constructor(source: AsyncIterable<Uint8Array>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  private async available(): Promise<boolean> {
    while (this.buffer.length === 0) {
      const next = await this.iterator.next();
      if (next.done) {
        return false;
      }
      this.buffer = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
    }
    return true;
  }

  async readExact(length: number): Promise<Buffer> {
    if (length === 0) {
      return Buffer.alloc(0);
    }
    if (!(await this.available())) {
      throw new Error("Unexpected EOF before record");
    }
    if (this.buffer.length >= length) {
      const slice = this.buffer.subarray(0, length);
      this.buffer = this.buffer.subarray(length);
      return slice;
    }
    const result = Buffer.allocUnsafe(length);
    let offset = 0;
    await this.streamBytes(length, (chunk) => {
      offset += chunk.copy(result, offset);
    });
    return result;
  }

  async streamBytes(length: number, onChunk: (chunk: Buffer) => void): Promise<void> {
    let remaining = length;
    while (remaining > 0) {
      if (!(await this.available())) {
        throw new Error("Unexpected EOF within record");
      }
      const take = Math.min(remaining, this.buffer.length);
      onChunk(this.buffer.subarray(0, take));
      this.buffer = this.buffer.subarray(take);
      remaining -= take;
    }
  }

  // Drain to EOF so upstream failures (including gzip trailer checks) are observed.
  async finish(allowZeroPadding = false): Promise<void> {
    while (await this.available()) {
      if (!allowZeroPadding || this.buffer.some((byte) => byte !== 0)) {
        throw new Error("Unexpected data after end marker");
      }
      this.buffer = Buffer.alloc(0);
    }
  }
}
