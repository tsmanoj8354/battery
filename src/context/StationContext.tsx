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
  dbOnline: boolean;
  healthLoading: boolean;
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

  const healthValid =
    healthQuery.isSuccess &&
    typeof healthQuery.data === 'object' &&
    healthQuery.data !== null &&
    healthQuery.data.status === 'ok';
  const systemValid =
    systemStatusQuery.isSuccess &&
    typeof systemStatusQuery.data === 'object' &&
    systemStatusQuery.data !== null &&
    Boolean(systemStatusQuery.data.api_label);

  const backendOnline = healthValid || systemValid;
  const dbOnline = Boolean(
    dbHealthQuery.data?.connected || dbHealthQuery.data?.status === 'connected'
  );
  const healthLoading = healthQuery.isLoading && !backendOnline;
  const backendError = healthQuery.isError
    ? parseApiError(healthQuery.error).message
    : healthQuery.isSuccess && !healthValid
      ? 'Health endpoint returned an unexpected response (check VITE_API_BASE_URL).'
      : null;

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
        dbOnline,
        healthLoading,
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
