export interface TeamInfo {
  id?: string;
  abbreviation: string;
  displayName: string;
  shortDisplayName: string;
  name: string;
  location: string;
  primaryColor: string;
  secondaryColor: string;
  logo?: string;
}

export interface GameCompetitor {
  homeAway: 'home' | 'away';
  team: TeamInfo;
  score: number;
  winner?: boolean;
}

export type GameState = 'pre' | 'in' | 'post';

export interface LastPlayInfo {
  id: string;
  typeText: string;
  text: string;
  isPenalty: boolean;
}

export interface GameSummary {
  id: string;
  name: string;
  shortName: string;
  date: string;
  state: GameState;
  statusDetail: string;
  statusShortDetail: string;
  period: number;
  displayClock: string;
  clockSeconds?: number;
  clockSyncedAt?: number;
  clockRunning?: boolean;
  home: GameCompetitor;
  away: GameCompetitor;
  venue?: string;
  broadcasts?: string[];
  possessionTeamAbbr?: string;
  downDistanceText?: string;
  lastPlay?: LastPlayInfo;
}

export interface LifxLight {
  id: string;
  uuid: string;
  label: string;
  connected: boolean;
  power: 'on' | 'off';
  brightness: number;
  color: {
    hue: number;
    saturation: number;
    kelvin: number;
  };
  group: {
    id: string;
    name: string;
  };
  location: {
    id: string;
    name: string;
  };
}

export interface LifxSelectorOption {
  selector: string;
  label: string;
  type: 'all' | 'location' | 'group' | 'light';
  count?: number;
  connected?: boolean;
}

export type BaseColorMode = 'split' | 'primary' | 'secondary' | 'keep';

export type ScoreKind =
  | 'touchdown'
  | 'field_goal'
  | 'extra_point'
  | 'two_point'
  | 'safety'
  | 'generic'
  | 'opponent_score'
  | 'penalty';

export interface SyncConfig {
  lifxToken: string;
  selector: string;
  selectedTeamAbbr: string;
  selectedGameId: string | null;
  followTeamAbbr: string | null;
  followPossession: boolean;
  flashOnPenalty: boolean;
  baseColorMode: BaseColorMode;
  primarySplitPercent: number; // 0 to 100
  brightness: number; // 0.1 to 1.0
  broadcastDelaySec: number; // 0 to 120
  pollIntervalSec: number; // 10 to 60
  celebrateOpponentScore: boolean;
  autoApplyBaseColor: boolean;
  enabled: boolean;
}

export interface PublicSyncConfig extends Omit<SyncConfig, 'lifxToken'> {
  hasToken: boolean;
  tokenSource: 'env' | 'ui' | 'none';
  maskedToken: string;
}

export interface BulbPreviewState {
  color: string;
  secondaryColor: string;
  brightness: number;
  effect: 'solid' | 'pulse' | 'breathe' | 'opponent' | 'penalty';
  effectLabel: string;
  effectUntil: number | null;
}

export interface SyncLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'score' | 'lifx' | 'warn' | 'error';
  message: string;
  meta?: Record<string, unknown>;
  detectedAt?: number;
}

export interface PendingCelebration {
  id: string;
  gameId: string;
  teamAbbr: string;
  scoreKind: ScoreKind;
  pointsDelta: number;
  newScore: string;
  triggerAt: number;
  description: string;
}

export interface LastScoreEvent {
  detectedAt: number;
  label: string;
  scoreKind: ScoreKind;
  teamAbbr: string;
}

export interface SyncStatus {
  running: boolean;
  lastPollAt: string | null;
  lastError: string | null;
  activeGame: GameSummary | null;
  activeTeam: TeamInfo | null;
  isDryRun: boolean;
  lastScoreEvent: LastScoreEvent | null;
  pendingCelebrations: PendingCelebration[];
  preview: BulbPreviewState;
  logs: SyncLogEntry[];
}
