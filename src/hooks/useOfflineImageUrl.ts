import { useEffect, useState } from 'react';
import { getOfflineImage, putOfflineImage } from '../offline/db';

function extractImageId(imageUrl: string | null): string | null {
  if (!imageUrl) return null;
  const match = imageUrl.match(/\/api\/images\/([0-9a-f-]+)$/i);
  return match ? match[1] : null;
}

/**
 * Resolves a task attachment URL from IndexedDB first (supporting offline-attached
 * and previously cached private images via ObjectURL), falling back to the
 * authenticated `/api/images/:id` endpoint and caching the fetched blob locally.
 */
export function useOfflineImageUrl(imageUrl: string | null): string | null {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(imageUrl);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    const imageId = extractImageId(imageUrl);

    if (!imageUrl) {
      setResolvedUrl(null);
      return;
    }

    if (!imageId) {
      setResolvedUrl(imageUrl);
      return;
    }

    const load = async () => {
      const localRecord = await getOfflineImage(imageId);
      if (!active) return;

      if (localRecord) {
        objectUrl = URL.createObjectURL(localRecord.blob);
        setResolvedUrl(objectUrl);
        return;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setResolvedUrl(null);
        return;
      }

      setResolvedUrl(imageUrl);

      try {
        const res = await fetch(imageUrl, { credentials: 'include' });
        if (!active || !res.ok) return;
        const mimeType = res.headers.get('Content-Type') || 'image/webp';
        if (!mimeType.startsWith('image/')) return;
        const blob = await res.blob();
        if (!active) return;
        await putOfflineImage({
          id: imageId,
          blob,
          mimeType,
          filename: `${imageId}.webp`,
          uploaded: true,
          createdAt: new Date().toISOString(),
        });
      } catch {
        // Ignore background cache errors when offline
      }
    };

    void load();

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [imageUrl]);

  return resolvedUrl;
}
