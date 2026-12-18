import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import { useOfflineImageUrl } from '../hooks/useOfflineImageUrl';
import { attachLightDismissFallback, closeDialogAnimated } from '../utils/dialog';

interface ImageLightboxProps {
  imageUrl: string | null;
  title: string;
  onClose: () => void;
}

export function ImageLightbox({ imageUrl, title, onClose }: ImageLightboxProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const resolvedUrl = useOfflineImageUrl(imageUrl);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (imageUrl && !dialog.open) {
      dialog.showModal();
    } else if (!imageUrl && dialog.open) {
      void closeDialogAnimated(dialog);
    }
  }, [imageUrl]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (e: Event) => {
      e.preventDefault();
      void closeDialogAnimated(dialog).then(() => onClose());
    };
    const cleanupLightDismiss = attachLightDismissFallback(dialog, () => {
      void closeDialogAnimated(dialog).then(() => onClose());
    });
    const handleClose = () => {
      dialog.returnValue = '';
      if (imageUrl) onClose();
    };
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);
    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      cleanupLightDismiss();
    };
  }, [imageUrl, onClose]);

  return (
    <dialog ref={dialogRef} aria-labelledby={headingId} closedby="any" style={{ inlineSize: 'min(92dvw, 48rem)' }}>
      <div className="dialog-header">
        <h1 id={headingId} className="dialog-title">
          {title || 'Task Attachment'}
        </h1>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label="Close image preview"
          autoFocus
          onClick={() => void closeDialogAnimated(dialogRef.current).then(() => onClose())}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="dialog-body" style={{ alignItems: 'center' }}>
        {resolvedUrl ? (
          <img
            src={resolvedUrl}
            alt={`Attachment for ${title}`}
            style={{ maxBlockSize: '70dvh', inlineSize: 'auto', borderRadius: 12 }}
          />
        ) : imageUrl ? (
          <p className="field-hint">This attachment is stored on the server. Connect to view it.</p>
        ) : null}
      </div>
    </dialog>
  );
}
