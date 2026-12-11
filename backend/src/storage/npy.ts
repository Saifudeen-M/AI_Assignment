/**
 * Minimal reader and writer for NumPy .npy files (format v1.0, little-endian float32, 2-D).
 * Files written here load with numpy.load(). Vectors are stored in .npy so they can be used
 * from Python directly.
 */

export function encodeNpy(rows: number, dim: number, data: Float32Array): Buffer {
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${rows}, ${dim}), }`;
  // The spec requires the header (including the 10-byte prefix and the trailing newline) to be a multiple of 64 bytes.
  const unpadded = 10 + header.length + 1;
  header += " ".repeat((64 - (unpadded % 64)) % 64) + "\n";
  const headerBuf = Buffer.from(header, "latin1");

  const prefix = Buffer.alloc(10);
  prefix[0] = 0x93;
  prefix.write("NUMPY", 1, "latin1");
  prefix[6] = 1; // major version
  prefix[7] = 0; // minor version
  prefix.writeUInt16LE(headerBuf.length, 8);

  const body = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.concat([prefix, headerBuf, body]);
}

export function decodeNpy(buf: Buffer): { rows: number; dim: number; data: Float32Array } {
  if (buf[0] !== 0x93 || buf.toString("latin1", 1, 6) !== "NUMPY") throw new Error("Not an .npy file.");
  const headerLen = buf.readUInt16LE(8);
  const header = buf.toString("latin1", 10, 10 + headerLen);
  if (!header.includes("'<f4'") || header.includes("'fortran_order': True")) {
    throw new Error("Unsupported .npy dtype or order.");
  }
  const shape = header.match(/'shape': \((\d+), (\d+)\)/);
  if (!shape) throw new Error("Unsupported .npy shape.");

  const rows = Number(shape[1]);
  const dim = Number(shape[2]);
  const start = 10 + headerLen;
  // Copy first so the Float32Array starts at a properly aligned offset.
  const bytes = new Uint8Array(buf.subarray(start, start + rows * dim * 4));
  return { rows, dim, data: new Float32Array(bytes.buffer) };
}
