export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const PHOTO_CHUNK_BYTES = 24576;

// Remove private EXIF/IPTC/comment segments without recompressing JPEG image data.
export function stripJpegMetadata(bytes) {
  if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error('invalidPhoto');
  const parts = [bytes.subarray(0, 2)];
  let hadExif = false;
  let offset = 2;
  while (offset < bytes.length) {
    const start = offset;
    if (bytes[offset] !== 255) throw new Error('invalidPhoto');
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 218 || marker === 217) return { blob: new Blob([...parts, bytes.subarray(start)], { type: 'image/jpeg' }), hadExif };
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    const end = offset + length;
    if (length < 2 || end > bytes.length) throw new Error('invalidPhoto');
    if (marker === 225) hadExif = true;
    if (![225, 237, 254].includes(marker)) parts.push(bytes.subarray(start, end));
    offset = end;
  }
  throw new Error('invalidPhoto');
}

export async function preparePhoto(source) {
  const started = performance.now();
  const isFile = source instanceof Blob;
  if (isFile && (!source.type.startsWith('image/') || source.size > 12 * 1024 * 1024)) throw new Error('invalidPhoto');
  const url = isFile ? URL.createObjectURL(source) : null;
  try {
    const image = isFile ? new Image() : source;
    if (isFile) { image.src = url; await image.decode(); }
    const width = image.naturalWidth || image.videoWidth;
    const height = image.naturalHeight || image.videoHeight;
    if (!width || width * height > 36_000_000) throw new Error('invalidPhoto');
    let blob;
    if (isFile && source.type === 'image/jpeg' && width * height <= 12_000_000) {
      const original = stripJpegMetadata(new Uint8Array(await source.arrayBuffer()));
      // Canvas bakes in phone EXIF orientation before metadata is discarded.
      if (!original.hadExif && original.blob.size <= MAX_PHOTO_BYTES) blob = original.blob;
    }
    if (!blob) {
      // Keep fine print at up to 2400 px; do not shrink repeatedly to meet a byte target.
      const scale = Math.min(1, 2400 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (blob?.size > MAX_PHOTO_BYTES) blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    }
    if (!blob || blob.size > MAX_PHOTO_BYTES) throw new Error('invalidPhoto');
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { blob, dataUrl, byteCount: blob.size, originalBytes: isFile ? source.size : null,
      prepareMs: Math.round(performance.now() - started) };
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

export function* photoFrames(buffer) {
  const bytes = new Uint8Array(buffer);
  for (let offset = 0; offset < bytes.length; offset += PHOTO_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + PHOTO_CHUNK_BYTES);
    const frame = new Uint8Array(chunk.length + 1);
    frame[0] = 2;
    frame.set(chunk, 1);
    yield frame;
  }
}
