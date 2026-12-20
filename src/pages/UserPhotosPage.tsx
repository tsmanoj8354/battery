import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image as ImageIcon, Loader2, Trash2 } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';
import type { UserPhotoRecord } from '../types/battguard';

const PrivatePhotoCard: React.FC<{
  photo: UserPhotoRecord;
  onDelete: (id: string) => void;
  deleting: boolean;
}> = ({ photo, onDelete, deleting }) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let localUrl: string | null = null;
    api
      .userPhotoBlob(photo.id)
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
  }, [photo.id]);

  return (
    <div className="bg-[#0D1422] border border-[#1E2B45] rounded-lg overflow-hidden flex flex-col">
      <div className="aspect-video bg-[#070B14] flex items-center justify-center overflow-hidden">
        {objectUrl ? (
          <img src={objectUrl} alt={photo.original_filename} className="w-full h-full object-cover" />
        ) : failed ? (
          <span className="text-[11px] text-red-400">Unable to load private image</span>
        ) : (
          <Loader2 className="w-5 h-5 text-cyan-400 animate-spin" />
        )}
      </div>
      <div className="p-3 space-y-2 text-xs flex-1 flex flex-col justify-between">
        <div>
          <div className="font-medium text-slate-200 truncate">{photo.original_filename}</div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
            {photo.battery_serial ?? 'No serial'} · {(photo.file_size_bytes / 1024).toFixed(1)} KB
          </div>
          <div className="text-[10px] font-mono text-slate-600 truncate mt-0.5">SHA-256: {photo.sha256.slice(0, 16)}…</div>
        </div>
        <div className="flex items-center justify-between pt-2 border-t border-[#18233A]">
          <span className="text-[11px] text-slate-500">{new Date(photo.created_at).toLocaleDateString()}</span>
          <button
            type="button"
            disabled={deleting}
            onClick={() => onDelete(photo.id)}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-red-300 hover:text-red-200 bg-red-500/10 border border-red-500/30 rounded disabled:opacity-40"
          >
            <Trash2 className="w-3 h-3" />
            Delete
          </button>
        </div>
      </div>
    </div>
  );
};

export const UserPhotosPage: React.FC = () => {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['user', 'photos'],
    queryFn: api.userPhotos,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteUserPhoto(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['user', 'photos'] });
      void queryClient.invalidateQueries({ queryKey: ['user', 'dashboard'] });
    },
  });

  if (query.isLoading) return <LoadingStatePanel label="Loading your private photos..." />;
  if (query.isError) {
    const parsed = parseApiError(query.error);
    return parsed.isNetworkError ? (
      <ServiceStateNotice onRetry={() => void query.refetch()} />
    ) : (
      <ErrorStatePanel message={parsed.message} onRetry={() => void query.refetch()} />
    );
  }

  const photos = query.data ?? [];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">My Photos</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Photos are fetched via authenticated proxy endpoints and are never exposed on public static URLs.
          </p>
        </div>
        <ImageIcon className="w-5 h-5 text-cyan-400" />
      </div>

      {deleteMutation.isError && (
        <ErrorStatePanel message={parseApiError(deleteMutation.error).message} />
      )}

      {photos.length === 0 ? (
        <EmptyDataPanel message="No private photos have been saved to your account yet. Run an authenticated scan to store images here." />
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {photos.map((photo) => (
            <PrivatePhotoCard
              key={photo.id}
              photo={photo}
              deleting={deleteMutation.isPending && deleteMutation.variables === photo.id}
              onDelete={(id) => deleteMutation.mutate(id)}
            />
          ))}
        </div>
      )}
    </div>
  );
};
