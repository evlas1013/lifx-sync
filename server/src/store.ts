import fs from 'node:fs';
import path from 'node:path';
import type { PublicSyncConfig, SyncConfig } from './types.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

export const DEFAULT_CONFIG: SyncConfig = {
  lifxToken: '',
  selector: 'all',
  selectedTeamAbbr: 'KC',
  selectedGameId: null,
  followTeamAbbr: 'KC',
  followPossession: false,
  flashOnPenalty: true,
  baseColorMode: 'split',
  primarySplitPercent: 75,
  brightness: 0.75,
  broadcastDelaySec: 0,
  pollIntervalSec: 15,
  celebrateOpponentScore: false,
  autoApplyBaseColor: true,
  enabled: false,
};

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadConfig(): SyncConfig {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<SyncConfig>;
      return { ...DEFAULT_CONFIG, ...parsed };
    }
  } catch (err) {
    console.warn('Failed to load saved config, using defaults:', err);
  }
  return { ...DEFAULT_CONFIG };
}

export function saveConfig(config: SyncConfig): void {
  ensureDataDir();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

export function resolveToken(config: SyncConfig): {
  token: string;
  source: 'env' | 'ui' | 'none';
} {
  const envToken = process.env.LIFX_API_TOKEN?.trim();
  if (envToken) {
    return { token: envToken, source: 'env' };
  }
  const uiToken = config.lifxToken.trim();
  if (uiToken) {
    return { token: uiToken, source: 'ui' };
  }
  return { token: '', source: 'none' };
}

function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 8) return '••••••••';
  return `${token.slice(0, 4)}••••${token.slice(-4)}`;
}

export function toPublicConfig(config: SyncConfig): PublicSyncConfig {
  const { lifxToken: _unused, ...rest } = config;
  const resolved = resolveToken(config);
  return {
    ...rest,
    hasToken: resolved.token.length > 0,
    tokenSource: resolved.source,
    maskedToken: maskToken(resolved.token),
  };
}
