import React, { useEffect, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { api } from '../services/api';

interface InspectionPhotoThumbnailProps {
  photoId?: string | null;
  alt?: string;
  size?: 'sm' | 'lg';
}

export const InspectionPhotoThumbnail: React.FC<InspectionPhotoThumbnailProps> = ({
  photoId,
  alt = 'Battery inspection image',
  size = 'sm',
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!photoId) {
      setObjectUrl(null);
      setFailed(false);
      return;
    }
    let active = true;
    let localUrl: string | null = null;
    setFailed(false);
    api
      .userPhotoBlob(photoId)
      .then((blob) => {
        if (!active) return;
        localUrl = URL.createObjectURL(blob);
        setObjectUrl(localUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [photoId]);

  if (size === 'lg') {
    if (!photoId || failed || !objectUrl) return null;
    return (
      <div className="bg-[#070B14] border border-[#1E2B45] rounded-md overflow-hidden">
        <img src={objectUrl} alt={alt} className="w-full max-h-64 object-contain mx-auto" />
      </div>
    );
  }

  return (
    <div className="w-12 h-9 rounded bg-[#070B14] border border-[#1E2B45] overflow-hidden flex items-center justify-center shrink-0">
      {objectUrl && !failed ? (
        <img src={objectUrl} alt={alt} className="w-full h-full object-cover" />
      ) : (
        <ImageIcon className="w-4 h-4 text-slate-600" />
      )}
    </div>
  );
};
