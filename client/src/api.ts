import { browserApi } from './browserSync';
import type {
  GameSummary,
  LifxSelectorOption,
  PublicSyncConfig,
  ScoreKind,
  SyncStatus,
  TeamInfo,
} from './types';

const IS_STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (HTTP ${res.status})`);
  }
  return data;
}

const serverApi = {
  getTeams: () => jsonRequest<{ teams: TeamInfo[] }>('/api/teams'),
  getStatus: () =>
    jsonRequest<{ status: SyncStatus; config: PublicSyncConfig }>('/api/status'),
  updateConfig: (patch: Record<string, unknown>) =>
    jsonRequest<{ config: PublicSyncConfig; status: SyncStatus }>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  getGames: () =>
    jsonRequest<{ games: GameSummary[]; status: SyncStatus }>('/api/games'),
  getLights: () =>
    jsonRequest<{
      selectors: LifxSelectorOption[];
      isDryRun?: boolean;
      error?: string;
    }>('/api/lifx/lights'),
  startSync: () =>
    jsonRequest<{ status: SyncStatus; config: PublicSyncConfig }>(
      '/api/sync/start',
      { method: 'POST' },
    ),
  stopSync: () =>
    jsonRequest<{ status: SyncStatus; config: PublicSyncConfig }>(
      '/api/sync/stop',
      { method: 'POST' },
    ),
  applyTeamColor: () =>
    jsonRequest<{ ok: boolean; status: SyncStatus }>('/api/lifx/apply-color', {
      method: 'POST',
    }),
  testCelebration: (kind: ScoreKind) =>
    jsonRequest<{ ok: boolean; status: SyncStatus }>('/api/lifx/test', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    }),
  stopEffects: () =>
    jsonRequest<{ ok: boolean; status: SyncStatus }>('/api/lifx/stop-effects', {
      method: 'POST',
    }),
  simulateScore: (kind: ScoreKind) =>
    jsonRequest<{ ok: boolean; status: SyncStatus }>('/api/simulate-score', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    }),
  autoSyncLag: (detectedAt?: number, label?: string) =>
    jsonRequest<{
      ok: boolean;
      offsetSec: number;
      config: PublicSyncConfig;
      status: SyncStatus;
    }>('/api/sync/auto-lag', {
      method: 'POST',
      body: JSON.stringify({ detectedAt, label }),
    }),
};

export const api = IS_STATIC_MODE ? browserApi : serverApi;
