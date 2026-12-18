/**
 * Compresses raster images client-side using a canvas before upload so mobile
 * camera photos (often 6-12 MB) upload quickly and fit cleanly within limits.
 */
export async function prepareImageForUpload(file: File): Promise<File> {
  if (file.type === 'image/gif' || (file.type === 'image/webp' && file.size <= 350 * 1024)) {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  try {
    const maxDim = 1440;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const targetWidth = Math.max(1, Math.round(bitmap.width * scale));
    const targetHeight = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/webp', 0.84);
    });

    if (!blob || blob.type !== 'image/webp') {
      return file;
    }
    if (file.type === 'image/webp' && blob.size >= file.size) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'attachment';
    return new File([blob], `${baseName}.webp`, { type: blob.type });
  } finally {
    bitmap.close();
  }
}
