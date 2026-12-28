import { findTeamByAbbr, NFL_TEAMS, normalizeTeamAbbr } from './teams';
import type {
  BaseColorMode,
  BulbPreviewState,
  GameCompetitor,
  GameState,
  GameSummary,
  LastPlayInfo,
  LastScoreEvent,
  LifxSelectorOption,
  PendingCelebration,
  PublicSyncConfig,
  ScoreKind,
  SyncLogEntry,
  SyncStatus,
  TeamInfo,
} from './types';

const STORAGE_KEY = 'lifx-football-sync-config-v1';
const SCOREBOARD_URL =
  'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const LIFX_BASE = 'https://api.lifx.com/v1';
const MAX_LOGS = 60;

interface StoredConfig {
  lifxToken: string;
  selector: string;
  selectedTeamAbbr: string;
  selectedGameId: string | null;
  followTeamAbbr: string | null;
  followPossession: boolean;
  flashOnPenalty: boolean;
  baseColorMode: BaseColorMode;
  primarySplitPercent: number;
  brightness: number;
  broadcastDelaySec: number;
  pollIntervalSec: number;
  celebrateOpponentScore: boolean;
  autoApplyBaseColor: boolean;
  enabled: boolean;
}

const DEFAULT_CONFIG: StoredConfig = {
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

interface EspnCompetitorRaw {
  homeAway?: 'home' | 'away';
  score?: string;
  winner?: boolean;
  team?: {
    id?: string;
    abbreviation?: string;
    displayName?: string;
    shortDisplayName?: string;
    name?: string;
    location?: string;
    color?: string;
    alternateColor?: string;
    logo?: string;
  };
}

interface EspnEventRaw {
  id: string;
  name?: string;
  shortName?: string;
  date?: string;
  status?: {
    clock?: number;
    period?: number;
    displayClock?: string;
    type?: {
      state?: GameState;
      detail?: string;
      shortDetail?: string;
    };
  };
  competitions?: Array<{
    venue?: { fullName?: string };
    competitors?: EspnCompetitorRaw[];
    broadcasts?: Array<{ names?: string[] }>;
    geoBroadcasts?: Array<{ media?: { shortName?: string } }>;
    situation?: {
      possession?: string;
      downDistanceText?: string;
      lastPlay?: {
        id?: string;
        text?: string;
        penalty?: unknown;
        type?: { text?: string };
      };
    };
  }>;
}

interface LifxLightRaw {
  id: string;
  label: string;
  connected: boolean;
  group: { id: string; name: string };
  location: { id: string; name: string };
}

function loadConfig(): StoredConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return { ...DEFAULT_CONFIG, ...(JSON.parse(raw) as Partial<StoredConfig>) };
    }
  } catch {
    // Ignore corrupt localStorage
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(cfg: StoredConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota errors
  }
}

function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 8) return '••••••••';
  return `${token.slice(0, 4)}••••${token.slice(-4)}`;
}

function toPublicConfig(cfg: StoredConfig): PublicSyncConfig {
  const { lifxToken, ...rest } = cfg;
  const trimmed = lifxToken.trim();
  return {
    ...rest,
    hasToken: trimmed.length > 0,
    tokenSource: trimmed.length > 0 ? 'ui' : 'none',
    maskedToken: maskToken(trimmed),
  };
}

function encodeSelector(selector: string): string {
  return selector
    .split(',')
    .map((s) => encodeURIComponent(s.trim()))
    .filter(Boolean)
    .join(',');
}

function normalizeHex(hex: string | undefined, fallback: string): string {
  if (!hex) return fallback;
  const clean = hex.replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toUpperCase()}` : fallback;
}

function mapBroadcastName(raw: string): string | null {
  const upper = raw.trim().toUpperCase();
  if (!upper) return null;
  if (upper.includes('ESPN')) return 'ESPN';
  if (upper.includes('CBS') || upper.includes('PARAMOUNT')) return 'Paramount+';
  if (upper === 'FOX' || upper.startsWith('FOX ')) return 'Fox Broadcast';
  if (upper.includes('PRIME') || upper.includes('AMAZON')) return 'Amazon Prime';
  if (upper.includes('NBC') || upper.includes('PEACOCK')) return 'Peacock';
  if (upper.includes('NETFLIX')) return 'Netflix';
  if (upper.includes('DISNEY')) return 'Disney+';
  if (upper.includes('NFL NET') || upper.includes('NFL+')) return 'NFL+';
  return null;
}

function extractAllowedBroadcasts(
  competition: NonNullable<EspnEventRaw['competitions']>[number] | undefined,
): string[] {
  const found = new Set<string>();
  for (const b of competition?.broadcasts ?? []) {
    for (const name of b.names ?? []) {
      const mapped = mapBroadcastName(name);
      if (mapped) found.add(mapped);
    }
  }
  for (const gb of competition?.geoBroadcasts ?? []) {
    const mapped = mapBroadcastName(gb.media?.shortName ?? '');
    if (mapped) found.add(mapped);
  }
  return Array.from(found);
}

function mapCompetitor(raw: EspnCompetitorRaw): GameCompetitor {
  const abbr = normalizeTeamAbbr(raw.team?.abbreviation ?? 'NFL');
  const known = findTeamByAbbr(abbr);

  const team: TeamInfo = {
    id: raw.team?.id,
    abbreviation: abbr,
    displayName: raw.team?.displayName ?? known?.displayName ?? abbr,
    shortDisplayName:
      raw.team?.shortDisplayName ?? known?.shortDisplayName ?? abbr,
    name: raw.team?.name ?? known?.name ?? abbr,
    location: raw.team?.location ?? known?.location ?? '',
    primaryColor: known?.primaryColor ?? normalizeHex(raw.team?.color, '#E31837'),
    secondaryColor:
      known?.secondaryColor ?? normalizeHex(raw.team?.alternateColor, '#FFB81C'),
    logo: raw.team?.logo,
  };

  return {
    homeAway: raw.homeAway === 'home' ? 'home' : 'away',
    team,
    score: Number.parseInt(raw.score ?? '0', 10) || 0,
    winner: raw.winner,
  };
}

function classifyScoreDelta(delta: number): ScoreKind {
  if (delta >= 6) return 'touchdown';
  if (delta === 3) return 'field_goal';
  if (delta === 2) return 'two_point';
  if (delta === 1) return 'extra_point';
  return 'generic';
}

function describeScore(kind: ScoreKind, teamName: string, delta: number): string {
  switch (kind) {
    case 'touchdown':
      return `${teamName} TOUCHDOWN! (+${delta})`;
    case 'field_goal':
      return `${teamName} Field Goal! (+${delta})`;
    case 'extra_point':
      return `${teamName} Extra Point! (+${delta})`;
    case 'two_point':
      return `${teamName} 2-Point / Safety! (+${delta})`;
    case 'safety':
      return `${teamName} Safety! (+${delta})`;
    case 'opponent_score':
      return `Opponent scored (+${delta})`;
    case 'penalty':
      return 'FLAG on the play!';
    default:
      return `${teamName} scored (+${delta})`;
  }
}

class BrowserSyncEngine {
  private config: StoredConfig;
  private pollTimer: number | null = null;
  private delayTimers = new Map<string, number>();
  private penaltyHoldTimer: number | null = null;
  private previewTimer: number | null = null;
  private lastScores = new Map<string, { home: number; away: number }>();
  private lastGameStates = new Map<string, GameState>();
  private lastPenaltyPlayIds = new Map<string, string>();
  private appliedStateKey: string | null = null;
  private celebrationActiveUntil = 0;
  private isPolling = false;
  private cachedGames: GameSummary[] = [];
  private activeGame: GameSummary | null = null;
  private lastPollAt: string | null = null;
  private lastError: string | null = null;
  private lastScoreEvent: LastScoreEvent | null = null;
  private pendingCelebrations: PendingCelebration[] = [];
  private logs: SyncLogEntry[] = [];
  private preview: BulbPreviewState;

  constructor() {
    this.config = loadConfig();
    const team = this.getActiveTeam();
    this.preview = {
      color: team?.primaryColor ?? '#E31837',
      secondaryColor: team?.secondaryColor ?? '#FFB81C',
      brightness: this.config.brightness,
      effect: 'solid',
      effectLabel: 'Team Color Idle',
      effectUntil: null,
    };

    this.addLog(
      'info',
      this.hasToken()
        ? 'Static browser mode ready. LIFX token loaded from your browser storage.'
        : 'Static browser mode ready (no token yet). Your LIFX token stays private in this browser.',
    );

    if (this.config.enabled) {
      this.start();
    }
  }

  private hasToken(): boolean {
    return this.config.lifxToken.trim().length > 0;
  }

  private addLog(
    level: SyncLogEntry['level'],
    message: string,
    detectedAt?: number,
  ): void {
    this.logs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      level,
      message,
      detectedAt,
    });
    if (this.logs.length > MAX_LOGS) {
      this.logs.length = MAX_LOGS;
    }
  }

  private async lifxRequest<T>(endpoint: string, init: RequestInit = {}): Promise<T> {
    const token = this.config.lifxToken.trim();
    if (!token) {
      throw new Error('LIFX API token is not configured.');
    }

    const res = await fetch(`${LIFX_BASE}${endpoint}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) detail = `${detail}: ${body.error}`;
      } catch {
        // Ignore parse errors
      }
      throw new Error(`LIFX API error (${detail})`);
    }
    return (await res.json()) as T;
  }

  getActiveTeam(): TeamInfo | null {
    if (this.activeGame && this.config.followTeamAbbr) {
      const target = normalizeTeamAbbr(this.config.followTeamAbbr);
      if (this.activeGame.home.team.abbreviation === target) {
        return this.activeGame.home.team;
      }
      if (this.activeGame.away.team.abbreviation === target) {
        return this.activeGame.away.team;
      }
    }
    return (
      findTeamByAbbr(this.config.followTeamAbbr ?? this.config.selectedTeamAbbr) ??
      findTeamByAbbr('KC') ??
      null
    );
  }

  getOpponentTeam(): TeamInfo | null {
    const active = this.getActiveTeam();
    if (this.activeGame && active) {
      const target = normalizeTeamAbbr(active.abbreviation);
      if (this.activeGame.home.team.abbreviation === target) {
        return this.activeGame.away.team;
      }
      if (this.activeGame.away.team.abbreviation === target) {
        return this.activeGame.home.team;
      }
    }
    const fallbackAbbr = active?.abbreviation === 'DEN' ? 'KC' : 'DEN';
    return findTeamByAbbr(fallbackAbbr) ?? null;
  }

  private setPreviewSolid(): void {
    const team = this.getActiveTeam();
    const baseHex =
      this.config.baseColorMode === 'secondary'
        ? team?.secondaryColor ?? '#FFB81C'
        : team?.primaryColor ?? '#E31837';

    this.preview = {
      color: baseHex,
      secondaryColor:
        this.config.baseColorMode === 'secondary'
          ? team?.primaryColor ?? '#E31837'
          : team?.secondaryColor ?? '#FFB81C',
      brightness: this.config.brightness,
      effect: 'solid',
      effectLabel:
        this.config.baseColorMode === 'keep'
          ? 'Keeping Bulb Color'
          : this.config.baseColorMode === 'split'
            ? `${team?.shortDisplayName ?? 'Team'} ${this.config.primarySplitPercent}/${100 - this.config.primarySplitPercent} Split`
            : `${team?.shortDisplayName ?? 'Team'} ${this.config.baseColorMode === 'secondary' ? 'Secondary' : 'Primary'}`,
      effectUntil: null,
    };
  }

  private setPreviewEffect(
    effect: BulbPreviewState['effect'],
    label: string,
    durationMs: number,
    primaryHex: string,
    secondaryHex: string,
  ): void {
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
    }
    this.preview = {
      color: primaryHex,
      secondaryColor: secondaryHex,
      brightness: this.config.brightness,
      effect,
      effectLabel: label,
      effectUntil: Date.now() + durationMs,
    };
    this.previewTimer = window.setTimeout(() => {
      this.setPreviewSolid();
    }, durationMs);
  }

  getStatus(): SyncStatus {
    return {
      running: this.pollTimer !== null,
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
      activeGame: this.activeGame,
      activeTeam: this.getActiveTeam(),
      isDryRun: !this.hasToken(),
      lastScoreEvent: this.lastScoreEvent,
      pendingCelebrations: this.pendingCelebrations,
      preview: this.preview,
      logs: this.logs,
    };
  }

  getPublicConfig(): PublicSyncConfig {
    return toPublicConfig(this.config);
  }

  async refreshGames(): Promise<GameSummary[]> {
    const res = await fetch(SCOREBOARD_URL, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`ESPN scoreboard error: HTTP ${res.status}`);
    }
    const data = (await res.json()) as { events?: EspnEventRaw[] };
    const games: GameSummary[] = [];

    for (const event of data.events ?? []) {
      const comp = event.competitions?.[0];
      const homeRaw = comp?.competitors?.find((c) => c.homeAway === 'home');
      const awayRaw = comp?.competitors?.find((c) => c.homeAway === 'away');
      if (!homeRaw || !awayRaw) continue;

      const home = mapCompetitor(homeRaw);
      const away = mapCompetitor(awayRaw);
      const situation = comp?.situation;
      const possessionTeamAbbr = situation?.possession
        ? home.team.id === situation.possession
          ? home.team.abbreviation
          : away.team.id === situation.possession
            ? away.team.abbreviation
            : undefined
        : undefined;

      let lastPlay: LastPlayInfo | undefined;
      if (situation?.lastPlay?.id) {
        const typeText = situation.lastPlay.type?.text ?? '';
        const text = situation.lastPlay.text ?? '';
        const isPenalty =
          Boolean(situation.lastPlay.penalty) ||
          typeText.toUpperCase().includes('PENALTY') ||
          /\bPENALTY\b/i.test(text);
        lastPlay = {
          id: situation.lastPlay.id,
          typeText,
          text,
          isPenalty,
        };
      }

      const state = event.status?.type?.state ?? 'pre';
      const shortDetail = event.status?.type?.shortDetail ?? 'Scheduled';
      const clockSeconds =
        typeof event.status?.clock === 'number' ? event.status.clock : undefined;
      const isStoppedStatus = /halftime|end of|final|delayed/i.test(shortDetail);
      const isStoppedPlay = lastPlay
        ? /timeout|incomplete|penalty|two-minute|touchdown|field goal|punt|kickoff|end of/i.test(
            `${lastPlay.typeText} ${lastPlay.text}`,
          )
        : false;
      const clockRunning =
        state === 'in' &&
        clockSeconds !== undefined &&
        clockSeconds > 0 &&
        !isStoppedStatus &&
        !isStoppedPlay;

      games.push({
        id: event.id,
        name: event.name ?? '',
        shortName: event.shortName ?? '',
        date: event.date ?? '',
        state,
        statusDetail: event.status?.type?.detail ?? 'Scheduled',
        statusShortDetail: shortDetail,
        period: event.status?.period ?? 0,
        displayClock: event.status?.displayClock ?? '0:00',
        clockSeconds,
        clockSyncedAt: Date.now(),
        clockRunning,
        home,
        away,
        venue: comp?.venue?.fullName,
        broadcasts: extractAllowedBroadcasts(comp),
        possessionTeamAbbr,
        downDistanceText: situation?.downDistanceText,
        lastPlay,
      });
    }

    const order: Record<GameState, number> = { in: 0, pre: 1, post: 2 };
    games.sort((a, b) => {
      const diff = order[a.state] - order[b.state];
      return diff !== 0 ? diff : b.date.localeCompare(a.date);
    });

    this.cachedGames = games;
    this.lastPollAt = new Date().toISOString();
    this.lastError = null;

    if (this.config.selectedGameId) {
      this.activeGame = games.find((g) => g.id === this.config.selectedGameId) ?? null;
    } else {
      const target = normalizeTeamAbbr(this.config.selectedTeamAbbr);
      this.activeGame =
        games.find(
          (g) =>
            g.home.team.abbreviation === target ||
            g.away.team.abbreviation === target,
        ) ?? null;
    }

    return games;
  }

  async listSelectors(): Promise<{
    selectors: LifxSelectorOption[];
    isDryRun?: boolean;
    error?: string;
  }> {
    if (!this.hasToken()) {
      return {
        selectors: [{ selector: 'all', label: 'All Lights (preview)', type: 'all' }],
        isDryRun: true,
      };
    }

    try {
      const lights = await this.lifxRequest<LifxLightRaw[]>('/lights/all');
      const options: LifxSelectorOption[] = [
        { selector: 'all', label: `All Lights (${lights.length})`, type: 'all', count: lights.length },
      ];
      const locations = new Map<string, { name: string; count: number }>();
      const groups = new Map<string, { name: string; count: number }>();

      for (const l of lights) {
        const loc = locations.get(l.location.id) ?? { name: l.location.name, count: 0 };
        loc.count += 1;
        locations.set(l.location.id, loc);

        const grp = groups.get(l.group.id) ?? { name: l.group.name, count: 0 };
        grp.count += 1;
        groups.set(l.group.id, grp);
      }

      for (const [id, info] of locations.entries()) {
        options.push({ selector: `location_id:${id}`, label: `Location: ${info.name} (${info.count})`, type: 'location', count: info.count });
      }
      for (const [id, info] of groups.entries()) {
        options.push({ selector: `group_id:${id}`, label: `Group: ${info.name} (${info.count})`, type: 'group', count: info.count });
      }
      for (const l of lights) {
        options.push({
          selector: `id:${l.id}`,
          label: `Light: ${l.label}${l.connected ? '' : ' (offline)'}`,
          type: 'light',
          connected: l.connected,
        });
      }
      return { selectors: options, isDryRun: false };
    } catch (err) {
      return {
        selectors: [{ selector: 'all', label: 'All Lights', type: 'all' }],
        error: err instanceof Error ? err.message : 'Failed to reach LIFX API',
      };
    }
  }

  updateConfig(patch: Record<string, unknown>): {
    config: PublicSyncConfig;
    status: SyncStatus;
  } {
    const prevGameId = this.config.selectedGameId;
    const prevInterval = this.config.pollIntervalSec;
    const prevTeam = this.config.selectedTeamAbbr;
    const prevFollowTeam = this.config.followTeamAbbr;
    const prevColorMode = this.config.baseColorMode;
    const prevSplit = this.config.primarySplitPercent;
    const prevSelector = this.config.selector;

    this.config = {
      ...this.config,
      ...(patch as Partial<StoredConfig>),
    };
    this.config.primarySplitPercent = Math.min(
      100,
      Math.max(0, Math.round(this.config.primarySplitPercent)),
    );
    this.config.pollIntervalSec = Math.min(
      60,
      Math.max(1, Math.round(this.config.pollIntervalSec)),
    );

    if (this.config.selectedGameId !== prevGameId) {
      this.lastScores.clear();
      this.lastGameStates.clear();
      this.lastPenaltyPlayIds.clear();
      this.appliedStateKey = null;
      this.activeGame =
        this.cachedGames.find((g) => g.id === this.config.selectedGameId) ?? null;
    }

    if (this.config.selectedTeamAbbr !== prevTeam && !('followTeamAbbr' in patch)) {
      this.config.followTeamAbbr = this.config.selectedTeamAbbr;
    }

    saveConfig(this.config);

    const teamChanged =
      this.config.followTeamAbbr !== prevFollowTeam ||
      this.config.selectedTeamAbbr !== prevTeam ||
      this.config.selectedGameId !== prevGameId;
    const colorModeChanged =
      this.config.baseColorMode !== prevColorMode ||
      this.config.primarySplitPercent !== prevSplit ||
      this.config.selector !== prevSelector;

    if (colorModeChanged) {
      this.appliedStateKey = null;
    }

    if (this.preview.effect === 'solid') {
      this.setPreviewSolid();
    }

    if (teamChanged && this.pollTimer === null) {
      this.start();
    } else if ((teamChanged || colorModeChanged) && this.config.baseColorMode !== 'keep') {
      if (this.activeGame?.state === 'pre') {
        this.addLog(
          'info',
          `Waiting for kickoff (${this.activeGame.statusShortDetail}) — lights won't change until the game starts.`,
        );
      } else {
        void this.applyTeamColor().catch((err) => {
          this.addLog(
            'warn',
            `Could not auto-apply team colors: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }

    if (this.pollTimer !== null && this.config.pollIntervalSec !== prevInterval) {
      this.restartPollTimer();
    }

    return { config: this.getPublicConfig(), status: this.getStatus() };
  }

  private restartPollTimer(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
    }
    this.pollTimer = window.setInterval(() => {
      void this.pollOnce();
    }, this.config.pollIntervalSec * 1000);
  }

  private buildTeamStateKey(team: TeamInfo): string {
    return [
      'team',
      this.config.selector,
      team.abbreviation,
      this.config.baseColorMode,
      this.config.primarySplitPercent,
      this.config.brightness.toFixed(2),
    ].join(':');
  }

  private async reconcileGameState(targetGame: GameSummary): Promise<void> {
    if (Date.now() < this.celebrationActiveUntil) {
      return;
    }

    if (this.penaltyHoldTimer !== null) {
      if (this.appliedStateKey !== 'penalty') {
        await this.applyPenaltyYellow();
      }
      return;
    }

    const isTwoMinuteWarning =
      targetGame.state === 'in' &&
      (targetGame.period === 2 || targetGame.period === 4) &&
      !targetGame.clockRunning &&
      /two-minute warning|2-minute warning|two minute warning/i.test(
        `${targetGame.statusShortDetail} ${targetGame.lastPlay?.typeText ?? ''} ${targetGame.lastPlay?.text ?? ''}`,
      );
    const isBetweenQuarters =
      targetGame.state === 'in' &&
      (/halftime|end of/i.test(targetGame.statusShortDetail) || isTwoMinuteWarning);
    if (isBetweenQuarters) {
      const breakLabel = isTwoMinuteWarning
        ? 'Two-Minute Warning'
        : targetGame.statusShortDetail;
      const desiredKey = `intermission:${this.config.selector}:${this.config.brightness.toFixed(2)}`;
      if (this.appliedStateKey !== desiredKey) {
        this.addLog(
          'info',
          `Break (${breakLabel}) — fading lights to incandescent white (2700K).`,
        );
        await this.setIncandescentWhite(breakLabel);
      }
      return;
    }

    // Don't change lights before kickoff
    if (targetGame.state === 'pre') {
      return;
    }

    if (this.config.baseColorMode === 'keep') {
      return;
    }

    let desiredTeam = this.getActiveTeam();
    if (
      this.config.followPossession &&
      targetGame.state === 'in' &&
      targetGame.possessionTeamAbbr
    ) {
      desiredTeam =
        targetGame.home.team.abbreviation === targetGame.possessionTeamAbbr
          ? targetGame.home.team
          : targetGame.away.team;
      if (this.config.followTeamAbbr !== desiredTeam.abbreviation) {
        this.config.followTeamAbbr = desiredTeam.abbreviation;
        saveConfig(this.config);
        this.addLog(
          'info',
          `Possession: ${desiredTeam.displayName} — switching lights to their colors.`,
        );
      }
    }

    if (!desiredTeam) return;
    const desiredKey = this.buildTeamStateKey(desiredTeam);
    if (this.appliedStateKey !== desiredKey) {
      await this.applyTeamColor(desiredTeam);
    }
  }

  start(): void {
    this.config.enabled = true;
    saveConfig(this.config);
    this.appliedStateKey = null;
    this.restartPollTimer();
    this.addLog(
      'info',
      `Sync started in browser (polling ESPN every ${this.config.pollIntervalSec}s, delay ${this.config.broadcastDelaySec}s).`,
    );

    // Let pollOnce() reconcile immediately so we never overwrite Halftime/Break on startup
    void this.pollOnce();
  }

  stop(options?: { resetToWhite?: boolean }): void {
    const resetToWhite = options?.resetToWhite ?? true;
    this.config.enabled = false;
    saveConfig(this.config);
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const timer of this.delayTimers.values()) {
      window.clearTimeout(timer);
    }
    this.delayTimers.clear();
    if (this.penaltyHoldTimer !== null) {
      window.clearTimeout(this.penaltyHoldTimer);
      this.penaltyHoldTimer = null;
    }
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.celebrationActiveUntil = 0;
    this.appliedStateKey = null;
    this.pendingCelebrations = [];
    this.addLog(
      'info',
      resetToWhite
        ? 'Sync stopped — returning lights to regular incandescent white.'
        : 'Sync stopped.',
    );

    if (resetToWhite) {
      void this.setIncandescentWhite('Sync Stopped').catch((err) => {
        this.addLog(
          'warn',
          `Could not reset lights on stop: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  }

  private async pollOnce(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;
    try {
      const games = await this.refreshGames();
      const targetGame = this.config.selectedGameId
        ? games.find((g) => g.id === this.config.selectedGameId)
        : games.find((g) => {
            const abbr = normalizeTeamAbbr(this.config.selectedTeamAbbr);
            return (
              g.home.team.abbreviation === abbr ||
              g.away.team.abbreviation === abbr
            );
          });

      if (!targetGame) return;
      this.activeGame = targetGame;

      const followAbbr = normalizeTeamAbbr(
        this.config.followTeamAbbr ?? this.config.selectedTeamAbbr,
      );
      const prev = this.lastScores.get(targetGame.id);
      const prevState = this.lastGameStates.get(targetGame.id);
      this.lastScores.set(targetGame.id, {
        home: targetGame.home.score,
        away: targetGame.away.score,
      });
      this.lastGameStates.set(targetGame.id, targetGame.state);

      if (prevState && prevState !== 'post' && targetGame.state === 'post') {
        this.addLog(
          'info',
          `Game FINAL (${targetGame.away.team.abbreviation} ${targetGame.away.score} - ${targetGame.home.score} ${targetGame.home.team.abbreviation}). Stopping sync and resetting lights to 75% white.`,
        );
        this.stop({ resetToWhite: false });
        void this.resetLightsToWhite().catch((err) => {
          this.addLog(
            'warn',
            `Could not reset lights to white: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
        return;
      }

      if (
        this.config.flashOnPenalty &&
        targetGame.state === 'in' &&
        targetGame.lastPlay?.isPenalty
      ) {
        const lastPenId = this.lastPenaltyPlayIds.get(targetGame.id);
        if (lastPenId !== targetGame.lastPlay.id) {
          this.lastPenaltyPlayIds.set(targetGame.id, targetGame.lastPlay.id);
          const delayMs = this.config.broadcastDelaySec * 1000;
          const penText = targetGame.lastPlay.text || 'Penalty on the play';
          this.addLog(
            'warn',
            delayMs > 0
              ? `🚩 FLAG! ${penText} — queued for ${this.config.broadcastDelaySec}s delay.`
              : `🚩 FLAG! ${penText}`,
            Date.now(),
          );
          if (delayMs === 0) {
            void this.triggerCelebration('penalty');
          } else {
            const penTimerId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            const timer = window.setTimeout(() => {
              this.delayTimers.delete(penTimerId);
              void this.triggerCelebration('penalty');
            }, delayMs);
            this.delayTimers.set(penTimerId, timer);
          }
        }
      }

      // Single source-of-truth reconciliation: if the lights don't match the
      // current game state (possession, intermission, penalty, team colors), fix it now.
      await this.reconcileGameState(targetGame);

      if (!prev) {
        this.addLog(
          'info',
          `Tracking ${targetGame.away.team.abbreviation} ${targetGame.away.score} - ${targetGame.home.score} ${targetGame.home.team.abbreviation} (${targetGame.statusShortDetail}).`,
        );
        return;
      }

      const homeDelta = targetGame.home.score - prev.home;
      const awayDelta = targetGame.away.score - prev.away;

      if (homeDelta > 0) {
        const isFollowed = targetGame.home.team.abbreviation === followAbbr;
        const kind = isFollowed ? classifyScoreDelta(homeDelta) : 'opponent_score';
        if (isFollowed || this.config.celebrateOpponentScore) {
          this.scheduleCelebration(targetGame, targetGame.home.team, kind, homeDelta);
        }
      }

      if (awayDelta > 0) {
        const isFollowed = targetGame.away.team.abbreviation === followAbbr;
        const kind = isFollowed ? classifyScoreDelta(awayDelta) : 'opponent_score';
        if (isFollowed || this.config.celebrateOpponentScore) {
          this.scheduleCelebration(targetGame, targetGame.away.team, kind, awayDelta);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.addLog('error', `Scoreboard poll failed: ${msg}`);
    } finally {
      this.isPolling = false;
    }
  }

  scheduleCelebration(
    game: GameSummary,
    team: TeamInfo,
    kind: ScoreKind,
    pointsDelta: number,
  ): void {
    const detectedAt = Date.now();
    const delayMs = this.config.broadcastDelaySec * 1000;
    const description = describeScore(kind, team.shortDisplayName, pointsDelta);
    const newScore = `${game.away.team.abbreviation} ${game.away.score} - ${game.home.score} ${game.home.team.abbreviation}`;

    this.lastScoreEvent = {
      detectedAt,
      label: description,
      scoreKind: kind,
      teamAbbr: team.abbreviation,
    };

    if (delayMs === 0) {
      this.addLog('score', `${description} (${newScore})`, detectedAt);
      void this.triggerCelebration(kind, team);
      return;
    }

    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.pendingCelebrations.push({
      id,
      gameId: game.id,
      teamAbbr: team.abbreviation,
      scoreKind: kind,
      pointsDelta,
      newScore,
      triggerAt: detectedAt + delayMs,
      description,
    });
    this.addLog(
      'score',
      `${description} — queued for ${this.config.broadcastDelaySec}s broadcast delay.`,
      detectedAt,
    );

    const timer = window.setTimeout(() => {
      this.delayTimers.delete(id);
      this.pendingCelebrations = this.pendingCelebrations.filter((p) => p.id !== id);
      void this.triggerCelebration(kind, team);
    }, delayMs);

    this.delayTimers.set(id, timer);
  }

  autoSyncLag(detectedAt?: number, label?: string): number {
    const targetTime = detectedAt ?? this.lastScoreEvent?.detectedAt;
    if (!targetTime) {
      throw new Error('No recent scoring play detected yet.');
    }
    const targetLabel = label ?? this.lastScoreEvent?.label ?? 'recent score';
    const offsetSec = Math.min(120, Math.max(0, Math.round((Date.now() - targetTime) / 1000)));
    this.updateConfig({ broadcastDelaySec: offsetSec });
    this.addLog(
      'info',
      `Auto-synced TV lag to ${offsetSec}s (measured from "${targetLabel}").`,
    );
    return offsetSec;
  }

  private async applyPenaltyYellow(): Promise<void> {
    if (!this.hasToken()) {
      this.appliedStateKey = 'penalty';
      return;
    }
    await this.lifxRequest(`/lights/${encodeSelector(this.config.selector)}/state`, {
      method: 'PUT',
      body: JSON.stringify({
        power: 'on',
        color: '#FFD600',
        brightness: this.config.brightness,
        duration: 0.8,
      }),
    });
    this.appliedStateKey = 'penalty';
  }

  async applyTeamColor(teamOverride?: TeamInfo): Promise<void> {
    const team = teamOverride ?? this.getActiveTeam();
    if (!team) return;

    const stateKey = this.buildTeamStateKey(team);
    this.setPreviewSolid();

    if (this.config.baseColorMode === 'split') {
      const pct = this.config.primarySplitPercent;
      const secPct = 100 - pct;
      if (!this.hasToken()) {
        this.appliedStateKey = stateKey;
        this.addLog(
          'lifx',
          `[Preview] Applied ${team.shortDisplayName} ${pct}/${secPct} split on "${this.config.selector}" (${pct}% ${team.primaryColor}, ${secPct}% ${team.secondaryColor}) at ${Math.round(this.config.brightness * 100)}%.`,
        );
        return;
      }

      const lights = await this.lifxRequest<LifxLightRaw[]>(
        `/lights/${encodeSelector(this.config.selector)}`,
      );
      if (lights.length === 0) {
        this.addLog('warn', `No LIFX bulbs matched "${this.config.selector}".`);
        return;
      }

      const sorted = [...lights].sort((a, b) => a.label.localeCompare(b.label));
      const primaryCount = Math.round(sorted.length * (pct / 100));
      const secondaryCount = sorted.length - primaryCount;

      const states = sorted.map((light, idx) => ({
        selector: `id:${light.id}`,
        power: 'on' as const,
        color: idx < primaryCount ? team.primaryColor : team.secondaryColor,
        brightness: this.config.brightness,
        duration: 0.75,
      }));

      await this.lifxRequest('/lights/states', {
        method: 'PUT',
        body: JSON.stringify({ states }),
      });
      this.appliedStateKey = stateKey;
      this.addLog(
        'lifx',
        `Applied ${team.shortDisplayName} ${pct}/${secPct} split on "${this.config.selector}" (${primaryCount} primary ${team.primaryColor}, ${secondaryCount} secondary ${team.secondaryColor}) at ${Math.round(this.config.brightness * 100)}%.`,
      );
      return;
    }

    const colorHex =
      this.config.baseColorMode === 'secondary'
        ? team.secondaryColor
        : team.primaryColor;

    if (!this.hasToken()) {
      this.appliedStateKey = stateKey;
      this.addLog(
        'lifx',
        `[Preview] Set "${this.config.selector}" to ${team.shortDisplayName} (${colorHex}) at ${Math.round(this.config.brightness * 100)}%.`,
      );
      return;
    }

    await this.lifxRequest(`/lights/${encodeSelector(this.config.selector)}/state`, {
      method: 'PUT',
      body: JSON.stringify({
        power: 'on',
        color: colorHex,
        brightness: this.config.brightness,
        duration: 0.75,
      }),
    });
    this.appliedStateKey = stateKey;
    this.addLog(
      'lifx',
      `Set "${this.config.selector}" to ${team.shortDisplayName} (${colorHex}) at ${Math.round(this.config.brightness * 100)}%.`,
    );
  }

  private async runSplitEffect(
    effect: 'pulse' | 'breathe',
    team: TeamInfo,
    period: number,
    cycles: number,
    primaryBrightness?: number,
    secondaryBrightness?: number,
  ): Promise<void> {
    const primaryColor = primaryBrightness
      ? `${team.primaryColor} brightness:${primaryBrightness.toFixed(2)}`
      : team.primaryColor;
    const secondaryColor = secondaryBrightness
      ? `${team.secondaryColor} brightness:${secondaryBrightness.toFixed(2)}`
      : team.secondaryColor;

    // When using 75/25 split, invert each bulb's pulse target so BOTH primary
    // and secondary bulbs visibly react in an alternating stadium-style pattern.
    if (this.config.baseColorMode === 'split') {
      const lights = await this.lifxRequest<LifxLightRaw[]>(
        `/lights/${encodeSelector(this.config.selector)}`,
      );
      if (lights.length > 0) {
        const sorted = [...lights].sort((a, b) => a.label.localeCompare(b.label));
        const primaryCount = Math.round(
          sorted.length * (this.config.primarySplitPercent / 100),
        );

        await Promise.all(
          sorted.map((light, idx) => {
            const isPrimaryBulb = idx < primaryCount;
            const payload = {
              color: isPrimaryBulb ? secondaryColor : primaryColor,
              from_color: isPrimaryBulb ? primaryColor : secondaryColor,
              period,
              cycles,
              persist: false,
              power_on: true,
              ...(effect === 'breathe' ? { peak: 0.5 } : {}),
            };
            return this.lifxRequest(`/lights/id:${light.id}/effects/${effect}`, {
              method: 'POST',
              body: JSON.stringify(payload),
            });
          }),
        );
        return;
      }
    }

    const sel = encodeSelector(this.config.selector);
    await this.lifxRequest(`/lights/${sel}/effects/${effect}`, {
      method: 'POST',
      body: JSON.stringify({
        color: secondaryColor,
        from_color: primaryColor,
        period,
        cycles,
        persist: false,
        power_on: true,
        ...(effect === 'breathe' ? { peak: 0.5 } : {}),
      }),
    });
  }

  async triggerCelebration(kind: ScoreKind, teamOverride?: TeamInfo): Promise<void> {
    const team = teamOverride ?? this.getActiveTeam();
    const primary = team?.primaryColor ?? '#E31837';
    const secondary = team?.secondaryColor ?? '#FFB81C';
    const teamName = team?.shortDisplayName ?? 'Team';
    const activeTeam: TeamInfo = team ?? {
      abbreviation: 'NFL',
      displayName: teamName,
      shortDisplayName: teamName,
      name: teamName,
      location: '',
      primaryColor: primary,
      secondaryColor: secondary,
    };

    if (kind === 'penalty') {
      if (this.penaltyHoldTimer !== null) {
        window.clearTimeout(this.penaltyHoldTimer);
        this.penaltyHoldTimer = null;
      }
      this.setPreviewEffect('penalty', 'FLAG on the Play! (Holding 10s)', 10800, '#FFD600', '#FFD600');
      await this.applyPenaltyYellow();
      this.addLog(
        'lifx',
        `${this.hasToken() ? '' : '[Preview] '}FLAG: faded "${this.config.selector}" to solid yellow (#FFD600). Holding 10s before reconciling back to game state.`,
      );
      this.penaltyHoldTimer = window.setTimeout(() => {
        this.penaltyHoldTimer = null;
        this.appliedStateKey = null;
        if (this.activeGame) {
          void this.reconcileGameState(this.activeGame).catch((err) => {
            this.addLog(
              'warn',
              `Could not reconcile lights after flag: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        } else if (this.config.baseColorMode !== 'keep') {
          void this.applyTeamColor().catch(() => {});
        }
      }, 10000);
      return;
    }

    if (kind === 'touchdown') {
      this.celebrationActiveUntil = Date.now() + 6200;
      this.appliedStateKey = null;
      this.setPreviewEffect('breathe', `${teamName} Touchdown!`, 6000, secondary, primary);
      if (!this.hasToken()) {
        this.addLog('lifx', `[Preview] Touchdown FADE on "${this.config.selector}" (${secondary} ↔ ${primary}, 6 cycles).`);
        return;
      }
      await this.runSplitEffect('breathe', activeTeam, 1.0, 6);
      this.addLog('lifx', `Triggered Touchdown FADE on "${this.config.selector}".`);
      return;
    }

    if (kind === 'field_goal') {
      this.celebrationActiveUntil = Date.now() + 7400;
      this.appliedStateKey = null;
      this.setPreviewEffect('breathe', `${teamName} Field Goal!`, 7200, secondary, primary);
      if (!this.hasToken()) {
        this.addLog('lifx', `[Preview] Field Goal FADE on "${this.config.selector}" (${secondary} ↔ ${primary}, 4 cycles).`);
        return;
      }
      await this.runSplitEffect('breathe', activeTeam, 1.8, 4);
      this.addLog('lifx', `Triggered Field Goal FADE on "${this.config.selector}".`);
      return;
    }

    if (kind === 'opponent_score') {
      this.celebrationActiveUntil = Date.now() + 5600;
      this.appliedStateKey = null;
      const opponent = teamOverride ?? this.getOpponentTeam();
      const oppTeam: TeamInfo = opponent ?? {
        abbreviation: 'OPP',
        displayName: 'Opponent',
        shortDisplayName: 'Opponent',
        name: 'Opponent',
        location: '',
        primaryColor: '#334155',
        secondaryColor: '#0F172A',
      };
      const oppPrimary = oppTeam.primaryColor;
      const oppSecondary = oppTeam.secondaryColor;
      const oppName = oppTeam.shortDisplayName;
      const dimBrightness = Math.max(0.15, Math.min(0.4, this.config.brightness * 0.45));

      this.setPreviewEffect(
        'opponent',
        `${oppName} Score!`,
        5400,
        oppPrimary,
        oppSecondary,
      );
      if (!this.hasToken()) {
        this.addLog(
          'lifx',
          `[Preview] Opponent score DIM FADE on "${this.config.selector}" (${oppName}: ${oppPrimary} ↔ ${oppSecondary} at ${Math.round(dimBrightness * 100)}%).`,
        );
        return;
      }
      await this.runSplitEffect('breathe', oppTeam, 1.8, 3, dimBrightness, 0.12);
      this.addLog(
        'lifx',
        `Triggered Opponent score DIM FADE on "${this.config.selector}" (${oppName}: ${oppPrimary} ↔ ${oppSecondary}).`,
      );
      return;
    }

    this.setPreviewEffect('breathe', `${teamName} Score!`, 3300, secondary, primary);
    if (!this.hasToken()) {
      this.addLog('lifx', `[Preview] Score FADE on "${this.config.selector}" (3 cycles).`);
      return;
    }
    await this.runSplitEffect('breathe', activeTeam, 1.1, 3);
    this.addLog('lifx', `Triggered Score FADE on "${this.config.selector}".`);
  }

  async setIncandescentWhite(label = 'Intermission'): Promise<void> {
    this.preview = {
      color: '#FFD9A0',
      secondaryColor: '#FFF0D4',
      brightness: this.config.brightness,
      effect: 'solid',
      effectLabel: `${label} · Incandescent White`,
      effectUntil: null,
    };

    if (!this.hasToken()) {
      this.addLog(
        'lifx',
        `[Preview] Set "${this.config.selector}" to incandescent white (kelvin:2700) at ${Math.round(this.config.brightness * 100)}%.`,
      );
      return;
    }

    await this.lifxRequest(`/lights/${encodeSelector(this.config.selector)}/state`, {
      method: 'PUT',
      body: JSON.stringify({
        power: 'on',
        color: 'kelvin:2700 saturation:0',
        brightness: this.config.brightness,
        duration: 1.5,
      }),
    });
    this.appliedStateKey = `intermission:${this.config.selector}:${this.config.brightness.toFixed(2)}`;
    this.addLog(
      'lifx',
      `Set "${this.config.selector}" to incandescent white (kelvin:2700) at ${Math.round(this.config.brightness * 100)}%.`,
    );
  }

  async resetLightsToWhite(): Promise<void> {
    this.preview = {
      color: '#FFF4E0',
      secondaryColor: '#FFFFFF',
      brightness: 0.75,
      effect: 'solid',
      effectLabel: 'Game Final · 75% White',
      effectUntil: null,
    };

    if (!this.hasToken()) {
      this.addLog(
        'lifx',
        `[Preview] Reset "${this.config.selector}" to 75% white light (kelvin:3500).`,
      );
      return;
    }

    await this.lifxRequest(`/lights/${encodeSelector(this.config.selector)}/state`, {
      method: 'PUT',
      body: JSON.stringify({
        power: 'on',
        color: 'kelvin:3500 saturation:0',
        brightness: 0.75,
        duration: 1.5,
      }),
    });
    this.appliedStateKey = 'final';
    this.addLog(
      'lifx',
      `Reset "${this.config.selector}" to 75% white light (kelvin:3500).`,
    );
  }

  async stopEffects(): Promise<void> {
    if (this.penaltyHoldTimer !== null) {
      window.clearTimeout(this.penaltyHoldTimer);
      this.penaltyHoldTimer = null;
    }
    if (this.previewTimer !== null) {
      window.clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.setPreviewSolid();
    if (!this.hasToken()) {
      this.addLog('lifx', `[Preview] Stopped effects on "${this.config.selector}".`);
      return;
    }
    await this.lifxRequest(`/lights/${encodeSelector(this.config.selector)}/effects/off`, {
      method: 'POST',
      body: JSON.stringify({ power_off: false }),
    });
    this.addLog('lifx', `Stopped active effects on "${this.config.selector}".`);
  }

  simulateScore(kind: ScoreKind): void {
    const team = this.getActiveTeam();
    if (!team) return;
    const points =
      kind === 'touchdown' ? 6 : kind === 'field_goal' ? 3 : kind === 'extra_point' ? 1 : 2;
    const fakeGame: GameSummary = this.activeGame ?? {
      id: 'sim-game',
      name: `${team.displayName} (Simulated)`,
      shortName: `${team.abbreviation} SIM`,
      date: new Date().toISOString(),
      state: 'in',
      statusDetail: 'Simulated',
      statusShortDetail: 'SIM Q4 1:42',
      period: 4,
      displayClock: '1:42',
      home: { homeAway: 'home', team, score: points },
      away: { homeAway: 'away', team, score: 0 },
    };
    this.scheduleCelebration(fakeGame, team, kind, points);
  }
}

let singleton: BrowserSyncEngine | null = null;
function getEngine(): BrowserSyncEngine {
  if (!singleton) {
    singleton = new BrowserSyncEngine();
  }
  return singleton;
}

export const browserApi = {
  getTeams: async () => ({ teams: NFL_TEAMS }),
  getStatus: async () => ({
    status: getEngine().getStatus(),
    config: getEngine().getPublicConfig(),
  }),
  updateConfig: async (patch: Record<string, unknown>) =>
    getEngine().updateConfig(patch),
  getGames: async () => {
    const games = await getEngine().refreshGames();
    return { games, status: getEngine().getStatus() };
  },
  getLights: async () => getEngine().listSelectors(),
  startSync: async () => {
    getEngine().start();
    return {
      status: getEngine().getStatus(),
      config: getEngine().getPublicConfig(),
    };
  },
  stopSync: async () => {
    getEngine().stop({ resetToWhite: false });
    await getEngine().stopEffects();
    await getEngine().setIncandescentWhite('Sync Stopped');
    return {
      status: getEngine().getStatus(),
      config: getEngine().getPublicConfig(),
    };
  },
  applyTeamColor: async () => {
    await getEngine().applyTeamColor();
    return { ok: true, status: getEngine().getStatus() };
  },
  testCelebration: async (kind: ScoreKind) => {
    await getEngine().triggerCelebration(kind);
    return { ok: true, status: getEngine().getStatus() };
  },
  stopEffects: async () => {
    await getEngine().stopEffects();
    return { ok: true, status: getEngine().getStatus() };
  },
  simulateScore: async (kind: ScoreKind) => {
    getEngine().simulateScore(kind);
    return { ok: true, status: getEngine().getStatus() };
  },
  autoSyncLag: async (detectedAt?: number, label?: string) => {
    const offsetSec = getEngine().autoSyncLag(detectedAt, label);
    return {
      ok: true,
      offsetSec,
      config: getEngine().getPublicConfig(),
      status: getEngine().getStatus(),
    };
  },
};
