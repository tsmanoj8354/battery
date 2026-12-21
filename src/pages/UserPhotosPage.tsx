import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Trash2, Upload } from 'lucide-react';
import { api, parseApiError } from '../services/api';
import { EmptyDataPanel, ErrorStatePanel, LoadingStatePanel, ServiceStateNotice } from '../components/ServiceState';
import { useToast } from '../context/ToastContext';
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
          <span className="text-[11px] text-red-400">Image unavailable</span>
        ) : (
          <Loader2 className="w-5 h-5 text-cyan-400 animate-spin" />
        )}
      </div>
      <div className="p-3 space-y-2 text-xs flex-1 flex flex-col justify-between">
        <div>
          <div className="font-medium text-slate-200 truncate">{photo.original_filename}</div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5 tabular-nums">
            {photo.battery_serial ? `${photo.battery_serial} · ` : ''}
            {(photo.file_size_bytes / 1024).toFixed(1)} KB
          </div>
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
  const { pushToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const query = useQuery({
    queryKey: ['user', 'photos'],
    queryFn: api.userPhotos,
  });

  const uploadMutation = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return api.uploadUserPhoto(fd);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['user', 'photos'] });
      void queryClient.invalidateQueries({ queryKey: ['user', 'dashboard'] });
      pushToast({ title: 'Photo uploaded to library', tone: 'success' });
    },
    onError: (err) => {
      pushToast({ title: 'Photo upload failed', tone: 'error', description: parseApiError(err).message });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteUserPhoto(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['user', 'photos'] });
      void queryClient.invalidateQueries({ queryKey: ['user', 'dashboard'] });
      pushToast({ title: 'Photo deleted', tone: 'info' });
    },
    onError: (err) => {
      pushToast({ title: 'Failed to delete photo', tone: 'error', description: parseApiError(err).message });
    },
  });

  if (query.isLoading) return <LoadingStatePanel label="Loading photos..." />;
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">My Photos</h1>
          <p className="text-xs text-slate-400 mt-0.5">Battery images saved under your account.</p>
        </div>
        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) uploadMutation.mutate(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={uploadMutation.isPending}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 rounded-md"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploadMutation.isPending ? 'Uploading...' : 'Upload Photo'}
          </button>
        </div>
      </div>

      {(deleteMutation.isError || uploadMutation.isError) && (
        <ErrorStatePanel message={parseApiError(uploadMutation.error ?? deleteMutation.error).message} />
      )}

      {photos.length === 0 ? (
        <EmptyDataPanel message="No photos saved yet." />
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
