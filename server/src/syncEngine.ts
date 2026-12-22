import crypto from 'node:crypto';
import { fetchNflScoreboard } from './espn.js';
import { LifxClient } from './lifx.js';
import { loadConfig, resolveToken, saveConfig, toPublicConfig } from './store.js';
import { findTeamByAbbr, normalizeTeamAbbr } from './teams.js';
import type {
  BulbPreviewState,
  GameSummary,
  LastScoreEvent,
  PendingCelebration,
  PublicSyncConfig,
  ScoreKind,
  SyncConfig,
  SyncLogEntry,
  SyncStatus,
  TeamInfo,
} from './types.js';

const MAX_LOGS = 60;

export function classifyScoreDelta(delta: number): ScoreKind {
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
    default:
      return `${teamName} scored (+${delta})`;
  }
}

export class SyncEngine {
  private config: SyncConfig;
  private lifx: LifxClient;
  private pollTimer: NodeJS.Timeout | null = null;
  private delayTimers = new Map<string, NodeJS.Timeout>();
  private previewTimer: NodeJS.Timeout | null = null;
  private lastScores = new Map<string, { home: number; away: number }>();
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
    this.lifx = new LifxClient(() => resolveToken(this.config).token);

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
      this.lifx.hasToken()
        ? 'LIFX token detected. Ready to sync.'
        : 'Running in Preview Mode (no LIFX token yet). Test celebrations right in the dashboard!',
    );

    if (this.config.enabled) {
      this.start();
    }
  }

  private addLog(
    level: SyncLogEntry['level'],
    message: string,
    meta?: Record<string, unknown>,
    detectedAt?: number,
  ): void {
    const entry: SyncLogEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      message,
      meta,
      detectedAt,
    };
    this.logs.unshift(entry);
    if (this.logs.length > MAX_LOGS) {
      this.logs.length = MAX_LOGS;
    }
  }

  getConfig(): SyncConfig {
    return this.config;
  }

  getPublicConfig(): PublicSyncConfig {
    return toPublicConfig(this.config);
  }

  getLifxClient(): LifxClient {
    return this.lifx;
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
            ? `${team?.shortDisplayName ?? 'Team'} 75/25 Split`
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
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
    }
    this.preview = {
      color: primaryHex,
      secondaryColor: secondaryHex,
      brightness: this.config.brightness,
      effect,
      effectLabel: label,
      effectUntil: Date.now() + durationMs,
    };
    this.previewTimer = setTimeout(() => {
      this.setPreviewSolid();
    }, durationMs);
  }

  getCachedGames(): GameSummary[] {
    return this.cachedGames;
  }

  async refreshGames(date?: string): Promise<GameSummary[]> {
    const games = await fetchNflScoreboard(date);
    this.cachedGames = games;
    this.lastPollAt = new Date().toISOString();
    this.lastError = null;

    if (this.config.selectedGameId) {
      this.activeGame =
        games.find((g) => g.id === this.config.selectedGameId) ?? null;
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

  async updateConfig(patch: Partial<SyncConfig>): Promise<PublicSyncConfig> {
    const prevGameId = this.config.selectedGameId;
    const prevInterval = this.config.pollIntervalSec;
    const prevTeam = this.config.selectedTeamAbbr;

    this.config = {
      ...this.config,
      ...patch,
      brightness: Math.min(1, Math.max(0.1, patch.brightness ?? this.config.brightness)),
      broadcastDelaySec: Math.min(
        120,
        Math.max(0, Math.round(patch.broadcastDelaySec ?? this.config.broadcastDelaySec)),
      ),
      pollIntervalSec: Math.min(
        60,
        Math.max(10, Math.round(patch.pollIntervalSec ?? this.config.pollIntervalSec)),
      ),
    };

    saveConfig(this.config);

    if (this.config.selectedGameId !== prevGameId) {
      this.lastScores.clear();
      this.activeGame =
        this.cachedGames.find((g) => g.id === this.config.selectedGameId) ?? null;
    }

    if (this.config.selectedTeamAbbr !== prevTeam && !patch.followTeamAbbr) {
      this.config.followTeamAbbr = this.config.selectedTeamAbbr;
    }

    if (this.preview.effect === 'solid') {
      this.setPreviewSolid();
    }

    if (this.pollTimer && this.config.pollIntervalSec !== prevInterval) {
      this.restartPollTimer();
    }

    return this.getPublicConfig();
  }

  start(): void {
    this.config.enabled = true;
    saveConfig(this.config);
    this.restartPollTimer();
    this.addLog(
      'info',
      `Sync started (polling ESPN every ${this.config.pollIntervalSec}s, delay ${this.config.broadcastDelaySec}s).`,
    );

    if (this.config.autoApplyBaseColor && this.config.baseColorMode !== 'keep') {
      void this.applyTeamBaseColor().catch((err) => {
        this.addLog('warn', `Could not apply base color: ${err.message}`);
      });
    }

    void this.pollOnce();
  }

  stop(): void {
    this.config.enabled = false;
    saveConfig(this.config);
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const timer of this.delayTimers.values()) {
      clearTimeout(timer);
    }
    this.delayTimers.clear();
    this.pendingCelebrations = [];
    this.addLog('info', 'Sync stopped.');
  }

  private restartPollTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.config.pollIntervalSec * 1000);
  }

  async pollOnce(): Promise<void> {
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

      if (!targetGame) {
        return;
      }

      this.activeGame = targetGame;
      const followAbbr = normalizeTeamAbbr(
        this.config.followTeamAbbr ?? this.config.selectedTeamAbbr,
      );

      const prev = this.lastScores.get(targetGame.id);
      this.lastScores.set(targetGame.id, {
        home: targetGame.home.score,
        away: targetGame.away.score,
      });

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
        const kind: ScoreKind = isFollowed
          ? classifyScoreDelta(homeDelta)
          : 'opponent_score';
        if (isFollowed || this.config.celebrateOpponentScore) {
          this.scheduleCelebration(
            targetGame,
            targetGame.home.team,
            kind,
            homeDelta,
          );
        }
      }

      if (awayDelta > 0) {
        const isFollowed = targetGame.away.team.abbreviation === followAbbr;
        const kind: ScoreKind = isFollowed
          ? classifyScoreDelta(awayDelta)
          : 'opponent_score';
        if (isFollowed || this.config.celebrateOpponentScore) {
          this.scheduleCelebration(
            targetGame,
            targetGame.away.team,
            kind,
            awayDelta,
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      this.addLog('error', `Scoreboard poll failed: ${msg}`);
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
      this.addLog('score', `${description} (${newScore})`, undefined, detectedAt);
      void this.triggerCelebration(kind, team);
      return;
    }

    const id = crypto.randomUUID();
    const pending: PendingCelebration = {
      id,
      gameId: game.id,
      teamAbbr: team.abbreviation,
      scoreKind: kind,
      pointsDelta,
      newScore,
      triggerAt: detectedAt + delayMs,
      description,
    };
    this.pendingCelebrations.push(pending);
    this.addLog(
      'score',
      `${description} — queued for ${this.config.broadcastDelaySec}s broadcast delay.`,
      undefined,
      detectedAt,
    );

    const timer = setTimeout(() => {
      this.delayTimers.delete(id);
      this.pendingCelebrations = this.pendingCelebrations.filter(
        (p) => p.id !== id,
      );
      void this.triggerCelebration(kind, team);
    }, delayMs);

    this.delayTimers.set(id, timer);
  }

  async syncLagFromTimestamp(detectedAt?: number, label?: string): Promise<number> {
    const targetTime = detectedAt ?? this.lastScoreEvent?.detectedAt;
    if (!targetTime) {
      throw new Error('No recent scoring play detected yet.');
    }
    const targetLabel = label ?? this.lastScoreEvent?.label ?? 'recent score';
    const offsetSec = Math.min(120, Math.max(0, Math.round((Date.now() - targetTime) / 1000)));
    await this.updateConfig({ broadcastDelaySec: offsetSec });
    this.addLog(
      'info',
      `Auto-synced TV lag to ${offsetSec}s (measured from "${targetLabel}").`,
    );
    return offsetSec;
  }

  async applyTeamBaseColor(teamOverride?: TeamInfo): Promise<void> {
    const team = teamOverride ?? this.getActiveTeam();
    if (!team) return;

    this.setPreviewSolid();

    if (this.config.baseColorMode === 'split') {
      if (!this.lifx.hasToken()) {
        this.addLog(
          'lifx',
          `[Preview] Applied ${team.shortDisplayName} 75/25 split on "${this.config.selector}" (75% ${team.primaryColor}, 25% ${team.secondaryColor}) at ${Math.round(this.config.brightness * 100)}%.`,
        );
        return;
      }

      const lights = await this.lifx.listLights(this.config.selector);
      if (lights.length === 0) {
        this.addLog('warn', `No LIFX bulbs matched "${this.config.selector}".`);
        return;
      }

      const sorted = [...lights].sort((a, b) => a.label.localeCompare(b.label));
      const secondaryCount =
        sorted.length >= 2 ? Math.max(1, Math.round(sorted.length * 0.25)) : 0;
      const primaryCount = sorted.length - secondaryCount;

      const states = sorted.map((light, idx) => ({
        selector: `id:${light.id}`,
        power: 'on' as const,
        color: idx < primaryCount ? team.primaryColor : team.secondaryColor,
        brightness: this.config.brightness,
        duration: 0.75,
      }));

      await this.lifx.setStates(states);
      this.addLog(
        'lifx',
        `Applied ${team.shortDisplayName} 75/25 split on "${this.config.selector}" (${primaryCount} primary ${team.primaryColor}, ${secondaryCount} secondary ${team.secondaryColor}) at ${Math.round(this.config.brightness * 100)}%.`,
      );
      return;
    }

    const colorHex =
      this.config.baseColorMode === 'secondary'
        ? team.secondaryColor
        : team.primaryColor;

    if (!this.lifx.hasToken()) {
      this.addLog(
        'lifx',
        `[Preview] Set "${this.config.selector}" to ${team.shortDisplayName} (${colorHex}) at ${Math.round(this.config.brightness * 100)}% brightness.`,
      );
      return;
    }

    await this.lifx.setState(this.config.selector, {
      power: 'on',
      color: colorHex,
      brightness: this.config.brightness,
      duration: 0.75,
    });

    this.addLog(
      'lifx',
      `Set "${this.config.selector}" to ${team.shortDisplayName} (${colorHex}) at ${Math.round(this.config.brightness * 100)}%.`,
    );
  }

  async triggerCelebration(kind: ScoreKind, teamOverride?: TeamInfo): Promise<void> {
    const team = teamOverride ?? this.getActiveTeam();
    const primary = team?.primaryColor ?? '#E31837';
    const secondary = team?.secondaryColor ?? '#FFB81C';
    const teamName = team?.shortDisplayName ?? 'Team';

    if (kind === 'touchdown') {
      this.setPreviewEffect('pulse', `${teamName} Touchdown!`, 6500, secondary, primary);
      if (!this.lifx.hasToken()) {
        this.addLog(
          'lifx',
          `[Preview] Touchdown PULSE on "${this.config.selector}" (${secondary} ↔ ${primary}, 10 cycles).`,
        );
        return;
      }
      await this.lifx.pulse(this.config.selector, {
        color: secondary,
        from_color: primary,
        period: 0.6,
        cycles: 10,
        persist: false,
        power_on: true,
      });
      this.addLog(
        'lifx',
        `Triggered Touchdown PULSE on "${this.config.selector}" (${secondary} ↔ ${primary}).`,
      );
      return;
    }

    if (kind === 'field_goal') {
      this.setPreviewEffect('breathe', `${teamName} Field Goal!`, 6000, secondary, primary);
      if (!this.lifx.hasToken()) {
        this.addLog(
          'lifx',
          `[Preview] Field Goal BREATHE on "${this.config.selector}" (${secondary}, 4 cycles).`,
        );
        return;
      }
      await this.lifx.breathe(this.config.selector, {
        color: secondary,
        from_color: primary,
        period: 1.5,
        cycles: 4,
        persist: false,
        power_on: true,
      });
      this.addLog(
        'lifx',
        `Triggered Field Goal BREATHE on "${this.config.selector}" (${secondary}).`,
      );
      return;
    }

    if (kind === 'opponent_score') {
      const opponent = teamOverride ?? this.getOpponentTeam();
      const oppPrimary = opponent?.primaryColor ?? '#334155';
      const oppSecondary = opponent?.secondaryColor ?? '#0F172A';
      const oppName = opponent?.shortDisplayName ?? 'Opponent';
      const dimBrightness = Math.max(0.15, Math.min(0.4, this.config.brightness * 0.45));

      this.setPreviewEffect(
        'opponent',
        `${oppName} Score!`,
        4800,
        oppPrimary,
        oppSecondary,
      );
      if (!this.lifx.hasToken()) {
        this.addLog(
          'lifx',
          `[Preview] Opponent score DIM PULSE on "${this.config.selector}" (${oppName}: ${oppPrimary} ↔ ${oppSecondary} at ${Math.round(dimBrightness * 100)}%).`,
        );
        return;
      }
      await this.lifx.pulse(this.config.selector, {
        color: `${oppPrimary} brightness:${dimBrightness.toFixed(2)}`,
        from_color: `${oppSecondary} brightness:0.12`,
        period: 1.2,
        cycles: 4,
        persist: false,
        power_on: true,
      });
      this.addLog(
        'lifx',
        `Triggered Opponent score DIM PULSE on "${this.config.selector}" (${oppName}: ${oppPrimary} ↔ ${oppSecondary}).`,
      );
      return;
    }

    // extra_point, two_point, safety, generic
    const label =
      kind === 'extra_point'
        ? `${teamName} Extra Point!`
        : kind === 'two_point'
          ? `${teamName} 2-Point Conversion!`
          : kind === 'safety'
            ? `${teamName} Safety!`
            : `${teamName} Score!`;

    this.setPreviewEffect('pulse', label, 3200, secondary, primary);
    if (!this.lifx.hasToken()) {
      this.addLog(
        'lifx',
        `[Preview] ${label} PULSE on "${this.config.selector}" (4 cycles).`,
      );
      return;
    }
    await this.lifx.pulse(this.config.selector, {
      color: secondary,
      from_color: primary,
      period: 0.75,
      cycles: 4,
      persist: false,
      power_on: true,
    });
    this.addLog('lifx', `Triggered ${label} PULSE on "${this.config.selector}".`);
  }

  async stopEffects(): Promise<void> {
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.setPreviewSolid();

    if (!this.lifx.hasToken()) {
      this.addLog('lifx', `[Preview] Stopped effects on "${this.config.selector}".`);
      return;
    }

    await this.lifx.effectsOff(this.config.selector, false);
    this.addLog('lifx', `Stopped active effects on "${this.config.selector}".`);
  }

  getStatus(): SyncStatus {
    return {
      running: this.pollTimer !== null,
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
      activeGame: this.activeGame,
      activeTeam: this.getActiveTeam(),
      isDryRun: !this.lifx.hasToken(),
      lastScoreEvent: this.lastScoreEvent,
      pendingCelebrations: this.pendingCelebrations,
      preview: this.preview,
      logs: this.logs,
    };
  }
}
