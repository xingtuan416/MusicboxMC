import { NbtTag, TagType } from './tag';
import { coreError } from '../errors';
import { modifiedUtf8Bytes, MAX_MODIFIED_UTF8_BYTES } from './modifiedUtf8';

/** Big-endian NBT serializer (the NBT spec requires all primitives to be big-endian). */
class NbtWriter {
  private buf: Uint8Array<ArrayBuffer>;
  private view: DataView;
  private pos = 0;

  constructor(initial = 1024) {
    this.buf = new Uint8Array(initial);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    if (this.pos + extra <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.view = new DataView(next.buffer);
    this.buf = next;
  }

  u8(v: number): void {
    this.ensure(1);
    this.view.setUint8(this.pos, v);
    this.pos += 1;
  }

  i8(v: number): void {
    this.ensure(1);
    this.view.setInt8(this.pos, v);
    this.pos += 1;
  }

  i16(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.pos, v);
    this.pos += 2;
  }

  u16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, v);
    this.pos += 2;
  }

  i32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.pos, v);
    this.pos += 4;
  }

  i64(v: bigint): void {
    this.ensure(8);
    this.view.setBigInt64(this.pos, v);
    this.pos += 8;
  }

  f32(v: number): void {
    this.ensure(4);
    this.view.setFloat32(this.pos, v);
    this.pos += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.pos, v);
    this.pos += 8;
  }

  /** Modified UTF-8 string with an unsigned 16-bit byte length, as Java writes it. */
  str(s: string): void {
    // Reject before encoding. Modified UTF-8 uses at least one byte per UTF-16 code unit,
    // so a string longer than the limit in code units cannot fit, and there is no reason to
    // allocate three times its length to find that out. `s.length` is a lower bound on the
    // encoded size, which is why the exact check below stays.
    if (s.length > MAX_MODIFIED_UTF8_BYTES) {
      throw coreError('NBT_STRING_TOO_LONG', { bytes: s.length });
    }
    const bytes = modifiedUtf8Bytes(s);
    if (bytes.length > MAX_MODIFIED_UTF8_BYTES) {
      throw coreError('NBT_STRING_TOO_LONG', { bytes: bytes.length });
    }
    this.u16(bytes.length);
    this.ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }

  raw(bytes: Buffer | Uint8Array): void {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }

  private payload(tag: NbtTag): void {
    switch (tag.type) {
      case TagType.Byte:
        this.i8(tag.value);
        break;
      case TagType.Short:
        this.i16(tag.value);
        break;
      case TagType.Int:
        this.i32(tag.value);
        break;
      case TagType.Long:
        this.i64(tag.value);
        break;
      case TagType.Float:
        this.f32(tag.value);
        break;
      case TagType.Double:
        this.f64(tag.value);
        break;
      case TagType.String:
        this.str(tag.value);
        break;
      case TagType.ByteArray:
        this.i32(tag.value.length);
        for (let i = 0; i < tag.value.length; i++) this.i8(tag.value[i]!);
        break;
      case TagType.IntArray:
        this.i32(tag.value.length);
        for (let i = 0; i < tag.value.length; i++) this.i32(tag.value[i]!);
        break;
      case TagType.LongArray:
        this.i32(tag.value.length);
        for (const v of tag.value) this.i64(v);
        break;
      case TagType.List:
        if (
          tag.value.some((item) => item.type !== tag.elementType) ||
          (tag.value.length > 0 && tag.elementType === TagType.End)
        ) {
          throw coreError('NBT_LIST_TYPE_MISMATCH');
        }
        this.u8(tag.elementType);
        this.i32(tag.value.length);
        for (const item of tag.value) this.payload(item);
        break;
      case TagType.Compound:
        for (const [name, child] of tag.value) {
          this.u8(child.type);
          this.str(name);
          this.payload(child);
        }
        this.u8(TagType.End);
        break;
    }
  }

  /** Write a named tag, returning the bytes. */
  write(name: string, tag: NbtTag): Uint8Array<ArrayBuffer> {
    this.u8(tag.type);
    this.str(name);
    this.payload(tag);
    return this.buf.subarray(0, this.pos);
  }
}

export function writeNbt(name: string, tag: NbtTag): Buffer {
  return Buffer.from(writeNbtBytes(name, tag));
}

export function writeNbtBytes(name: string, tag: NbtTag): Uint8Array<ArrayBuffer> {
  return new NbtWriter().write(name, tag);
}
