import React, { createContext, useContext, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, parseApiError } from '../services/api';
import type { DatabaseHealthResponse, HealthResponse, ReadinessResponse, SystemStatusResponse } from '../types/battguard';

interface StationContextValue {
  stationCode: string;
  setStationCode: (code: string) => void;
  batterySerial: string;
  setBatterySerial: (serial: string) => void;
  cameraStatus: 'disconnected' | 'connected' | 'error';
  setCameraStatus: (status: 'disconnected' | 'connected' | 'error') => void;
  health: HealthResponse | undefined;
  dbHealth: DatabaseHealthResponse | undefined;
  readiness: ReadinessResponse | undefined;
  systemStatus: SystemStatusResponse | undefined;
  backendOnline: boolean;
  backendError: string | null;
  refetchHealth: () => void;
}

const StationContext = createContext<StationContextValue | null>(null);

export const StationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [stationCode, setStationCode] = useState('STN-A01');
  const [batterySerial, setBatterySerial] = useState('');
  const [cameraStatus, setCameraStatus] = useState<'disconnected' | 'connected' | 'error'>('disconnected');

  const healthQuery = useQuery({
    queryKey: ['system-health'],
    queryFn: api.apiHealth,
    refetchInterval: 15000,
    retry: false,
  });

  const dbHealthQuery = useQuery({
    queryKey: ['system-db-health'],
    queryFn: api.dbHealth,
    refetchInterval: 20000,
    retry: false,
  });

  const readyQuery = useQuery({
    queryKey: ['system-ready'],
    queryFn: api.apiReady,
    refetchInterval: 20000,
    retry: false,
  });

  const systemStatusQuery = useQuery({
    queryKey: ['system-status'],
    queryFn: api.systemStatus,
    refetchInterval: 20000,
    retry: false,
  });

  const backendOnline =
    (healthQuery.isSuccess && healthQuery.data?.status === 'ok') ||
    (systemStatusQuery.isSuccess && Boolean(systemStatusQuery.data?.api_label));
  const backendError = healthQuery.isError ? parseApiError(healthQuery.error).message : null;

  return (
    <StationContext.Provider
      value={{
        stationCode,
        setStationCode,
        batterySerial,
        setBatterySerial,
        cameraStatus,
        setCameraStatus,
        health: healthQuery.data,
        dbHealth: dbHealthQuery.data,
        readiness: readyQuery.data,
        systemStatus: systemStatusQuery.data,
        backendOnline,
        backendError,
        refetchHealth: () => {
          void healthQuery.refetch();
          void dbHealthQuery.refetch();
          void readyQuery.refetch();
          void systemStatusQuery.refetch();
        },
      }}
    >
      {children}
    </StationContext.Provider>
  );
};

export function useStation(): StationContextValue {
  const ctx = useContext(StationContext);
  if (!ctx) throw new Error('useStation must be used inside StationProvider');
  return ctx;
}
