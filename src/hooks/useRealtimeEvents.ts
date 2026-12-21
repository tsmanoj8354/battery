import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getAccessToken, getWsBaseUrl } from '../services/api';

export interface RealtimeEventMessage {
  event: string;
  payload?: Record<string, unknown>;
  timestamp?: string;
}

/**
 * Connects to authenticated FastAPI WebSocket /ws/events and immediately invalidates
 * matching React Query caches as backend updates arrive (inspections, SOP, alerts, models, training, health).
 */
export function useRealtimeEvents(enabled: boolean): {
  connected: boolean;
  lastEvent: RealtimeEventMessage | null;
} {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState<RealtimeEventMessage | null>(null);

  useEffect(() => {
    const explicitWs = (import.meta.env.VITE_WS_BASE_URL as string | undefined)?.trim();
    if (!enabled || !explicitWs) {
      setConnected(false);
      return;
    }
    const token = getAccessToken();
    if (!token) {
      setConnected(false);
      return;
    }

    let closedByUser = false;
    let reconnectTimer: number | null = null;
    let ws: WebSocket | null = null;

    const connect = () => {
      if (closedByUser) return;
      const wsBase = getWsBaseUrl();
      if (!wsBase) {
        setConnected(false);
        return;
      }
      ws = new WebSocket(`${wsBase}/ws/events?token=${encodeURIComponent(token)}`);
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        if (!closedByUser) {
          reconnectTimer = window.setTimeout(connect, 5000);
        }
      };
      ws.onerror = () => {
        setConnected(false);
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as RealtimeEventMessage;
          setLastEvent(msg);
          const type = msg.event ?? '';
          if (type.startsWith('inspection')) {
            void qc.invalidateQueries({ queryKey: ['dashboard-summary'] });
            void qc.invalidateQueries({ queryKey: ['dashboard-analytics'] });
            void qc.invalidateQueries({ queryKey: ['verification-history'] });
            void qc.invalidateQueries({ queryKey: ['verification-latest'] });
            void qc.invalidateQueries({ queryKey: ['audit-logs'] });
          } else if (type.startsWith('training')) {
            void qc.invalidateQueries({ queryKey: ['training-jobs'] });
          } else if (type.startsWith('model')) {
            void qc.invalidateQueries({ queryKey: ['models'] });
            void qc.invalidateQueries({ queryKey: ['system-ready'] });
          } else if (type.startsWith('sop')) {
            void qc.invalidateQueries({ queryKey: ['sops'] });
            void qc.invalidateQueries({ queryKey: ['audit-logs'] });
          } else if (type.startsWith('alert')) {
            void qc.invalidateQueries({ queryKey: ['alerts'] });
            void qc.invalidateQueries({ queryKey: ['dashboard-summary'] });
          } else if (type.startsWith('dataset')) {
            void qc.invalidateQueries({ queryKey: ['datasets'] });
          } else if (type.startsWith('system')) {
            void qc.invalidateQueries({ queryKey: ['system-health'] });
            void qc.invalidateQueries({ queryKey: ['system-ready'] });
          }
        } catch {
          // Ignore malformed WS payloads
        }
      };
    };

    connect();
    return () => {
      closedByUser = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [enabled, qc]);

  return { connected, lastEvent };
}
