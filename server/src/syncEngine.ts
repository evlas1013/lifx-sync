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
    case 'penalty':
      return 'FLAG on the play!';
    default:
      return `${teamName} scored (+${delta})`;
  }
}

export class SyncEngine {
  private config: SyncConfig;
  private lifx: LifxClient;
  private pollTimer: NodeJS.Timeout | null = null;
  private delayTimers = new Map<string, NodeJS.Timeout>();
  private penaltyHoldTimer: NodeJS.Timeout | null = null;
  private previewTimer: NodeJS.Timeout | null = null;
  private lastScores = new Map<string, { home: number; away: number }>();
  private lastGameStates = new Map<string, GameSummary['state']>();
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
    const prevFollowTeam = this.config.followTeamAbbr;
    const prevColorMode = this.config.baseColorMode;
    const prevSplit = this.config.primarySplitPercent;
    const prevSelector = this.config.selector;

    this.config = {
      ...this.config,
      ...patch,
      primarySplitPercent: Math.min(
        100,
        Math.max(0, Math.round(patch.primarySplitPercent ?? this.config.primarySplitPercent)),
      ),
      brightness: Math.min(1, Math.max(0.1, patch.brightness ?? this.config.brightness)),
      broadcastDelaySec: Math.min(
        120,
        Math.max(0, Math.round(patch.broadcastDelaySec ?? this.config.broadcastDelaySec)),
      ),
      pollIntervalSec: Math.min(
        60,
        Math.max(1, Math.round(patch.pollIntervalSec ?? this.config.pollIntervalSec)),
      ),
    };

    if (this.config.selectedTeamAbbr !== prevTeam && !patch.followTeamAbbr) {
      this.config.followTeamAbbr = this.config.selectedTeamAbbr;
    }

    saveConfig(this.config);

    if (this.config.selectedGameId !== prevGameId) {
      this.lastScores.clear();
      this.lastGameStates.clear();
      this.lastPenaltyPlayIds.clear();
      this.appliedStateKey = null;
      this.activeGame =
        this.cachedGames.find((g) => g.id === this.config.selectedGameId) ?? null;
    }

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

    if (teamChanged && !this.pollTimer) {
      // Auto-start sync when selecting a game or team (reconcileGameState handles pre-game wait)
      this.start();
    } else if ((teamChanged || colorModeChanged) && this.config.baseColorMode !== 'keep') {
      if (this.activeGame?.state === 'pre') {
        this.addLog(
          'info',
          `Waiting for kickoff (${this.activeGame.statusShortDetail}) — lights won't change until the game starts.`,
        );
      } else {
        void this.applyTeamBaseColor().catch((err) => {
          this.addLog(
            'warn',
            `Could not auto-apply team colors: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }

    if (this.pollTimer && this.config.pollIntervalSec !== prevInterval) {
      this.restartPollTimer();
    }

    return this.getPublicConfig();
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

    // 1. Active penalty flag hold takes priority over intermission & team colors
    if (this.penaltyHoldTimer !== null) {
      if (this.appliedStateKey !== 'penalty') {
        await this.applyPenaltyYellow();
      }
      return;
    }

    // 2. Between quarters / Halftime / Two-Minute Warning -> incandescent white (2700K)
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

    // 2.5. Don't change lights before kickoff
    if (targetGame.state === 'pre') {
      return;
    }

    // 3. Normal live/pre-game state -> follow possession or selected team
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
      await this.applyTeamBaseColor(desiredTeam);
    }
  }

  start(): void {
    this.config.enabled = true;
    saveConfig(this.config);
    this.appliedStateKey = null;
    this.restartPollTimer();
    this.addLog(
      'info',
      `Sync started (polling ESPN every ${this.config.pollIntervalSec}s, delay ${this.config.broadcastDelaySec}s).`,
    );

    // Let pollOnce() reconcile immediately so we never overwrite Halftime/Break on startup
    void this.pollOnce();
  }

  stop(options?: { resetToWhite?: boolean }): void {
    const resetToWhite = options?.resetToWhite ?? true;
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
    if (this.penaltyHoldTimer) {
      clearTimeout(this.penaltyHoldTimer);
      this.penaltyHoldTimer = null;
    }
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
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

  private restartPollTimer(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.config.pollIntervalSec * 1000);
  }

  async pollOnce(): Promise<void> {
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

      if (!targetGame) {
        return;
      }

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
            undefined,
            Date.now(),
          );
          if (delayMs === 0) {
            void this.triggerCelebration('penalty');
          } else {
            const penTimerId = crypto.randomUUID();
            const timer = setTimeout(() => {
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

  private async applyPenaltyYellow(): Promise<void> {
    if (!this.lifx.hasToken()) {
      this.appliedStateKey = 'penalty';
      return;
    }
    await this.lifx.setState(this.config.selector, {
      power: 'on',
      color: '#FFD600',
      brightness: this.config.brightness,
      duration: 0.8,
    });
    this.appliedStateKey = 'penalty';
  }

  async applyTeamBaseColor(teamOverride?: TeamInfo): Promise<void> {
    const team = teamOverride ?? this.getActiveTeam();
    if (!team) return;

    const stateKey = this.buildTeamStateKey(team);
    this.setPreviewSolid();

    if (this.config.baseColorMode === 'split') {
      const pct = this.config.primarySplitPercent;
      const secPct = 100 - pct;
      if (!this.lifx.hasToken()) {
        this.appliedStateKey = stateKey;
        this.addLog(
          'lifx',
          `[Preview] Applied ${team.shortDisplayName} ${pct}/${secPct} split on "${this.config.selector}" (${pct}% ${team.primaryColor}, ${secPct}% ${team.secondaryColor}) at ${Math.round(this.config.brightness * 100)}%.`,
        );
        return;
      }

      const lights = await this.lifx.listLights(this.config.selector);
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

      await this.lifx.setStates(states);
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

    if (!this.lifx.hasToken()) {
      this.appliedStateKey = stateKey;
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
      const lights = await this.lifx.listLights(this.config.selector);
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
            return effect === 'breathe'
              ? this.lifx.breathe(`id:${light.id}`, payload)
              : this.lifx.pulse(`id:${light.id}`, payload);
          }),
        );
        return;
      }
    }

    const payload = {
      color: secondaryColor,
      from_color: primaryColor,
      period,
      cycles,
      persist: false,
      power_on: true,
      ...(effect === 'breathe' ? { peak: 0.5 } : {}),
    };
    if (effect === 'breathe') {
      await this.lifx.breathe(this.config.selector, payload);
    } else {
      await this.lifx.pulse(this.config.selector, payload);
    }
  }

  async triggerCelebration(kind: ScoreKind, teamOverride?: TeamInfo): Promise<void> {
    const team = teamOverride ?? this.getActiveTeam();
    const primary = team?.primaryColor ?? '#E31837';
    const secondary = team?.secondaryColor ?? '#FFB81C';
    const teamName = team?.shortDisplayName ?? 'Team';
    const activeTeam = team ?? {
      abbreviation: 'NFL',
      displayName: teamName,
      shortDisplayName: teamName,
      name: teamName,
      location: '',
      primaryColor: primary,
      secondaryColor: secondary,
    };

    if (kind === 'penalty') {
      if (this.penaltyHoldTimer) {
        clearTimeout(this.penaltyHoldTimer);
        this.penaltyHoldTimer = null;
      }
      this.setPreviewEffect('penalty', 'FLAG on the Play! (Holding 10s)', 10800, '#FFD600', '#FFD600');
      await this.applyPenaltyYellow();
      this.addLog(
        'lifx',
        `${this.lifx.hasToken() ? '' : '[Preview] '}FLAG: faded "${this.config.selector}" to solid yellow (#FFD600). Holding 10s before reconciling back to game state.`,
      );
      this.penaltyHoldTimer = setTimeout(() => {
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
          void this.applyTeamBaseColor().catch(() => {});
        }
      }, 10000);
      return;
    }

    if (kind === 'touchdown') {
      this.celebrationActiveUntil = Date.now() + 6200;
      this.appliedStateKey = null;
      this.setPreviewEffect('breathe', `${teamName} Touchdown!`, 6000, secondary, primary);
      if (!this.lifx.hasToken()) {
        this.addLog(
          'lifx',
          `[Preview] Touchdown FADE on "${this.config.selector}" (${secondary} ↔ ${primary}, 6 cycles).`,
        );
        return;
      }
      await this.runSplitEffect('breathe', activeTeam, 1.0, 6);
      this.addLog(
        'lifx',
        `Triggered Touchdown FADE on "${this.config.selector}" (${secondary} ↔ ${primary}).`,
      );
      return;
    }

    if (kind === 'field_goal') {
      this.celebrationActiveUntil = Date.now() + 7400;
      this.appliedStateKey = null;
      this.setPreviewEffect('breathe', `${teamName} Field Goal!`, 7200, secondary, primary);
      if (!this.lifx.hasToken()) {
        this.addLog(
          'lifx',
          `[Preview] Field Goal FADE on "${this.config.selector}" (${secondary} ↔ ${primary}, 4 cycles).`,
        );
        return;
      }
      await this.runSplitEffect('breathe', activeTeam, 1.8, 4);
      this.addLog(
        'lifx',
        `Triggered Field Goal FADE on "${this.config.selector}" (${secondary} ↔ ${primary}).`,
      );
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
      if (!this.lifx.hasToken()) {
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

    // extra_point, two_point, safety, generic
    const label =
      kind === 'extra_point'
        ? `${teamName} Extra Point!`
        : kind === 'two_point'
          ? `${teamName} 2-Point Conversion!`
          : kind === 'safety'
            ? `${teamName} Safety!`
            : `${teamName} Score!`;

    this.setPreviewEffect('breathe', label, 3300, secondary, primary);
    if (!this.lifx.hasToken()) {
      this.addLog(
        'lifx',
        `[Preview] ${label} FADE on "${this.config.selector}" (3 cycles).`,
      );
      return;
    }
    await this.runSplitEffect('breathe', activeTeam, 1.1, 3);
    this.addLog('lifx', `Triggered ${label} FADE on "${this.config.selector}".`);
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

    if (!this.lifx.hasToken()) {
      this.addLog(
        'lifx',
        `[Preview] Set "${this.config.selector}" to incandescent white (kelvin:2700) at ${Math.round(this.config.brightness * 100)}%.`,
      );
      return;
    }

    await this.lifx.setState(this.config.selector, {
      power: 'on',
      color: 'kelvin:2700 saturation:0',
      brightness: this.config.brightness,
      duration: 1.5,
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

    if (!this.lifx.hasToken()) {
      this.addLog(
        'lifx',
        `[Preview] Reset "${this.config.selector}" to 75% white light (kelvin:3500).`,
      );
      return;
    }

    await this.lifx.setState(this.config.selector, {
      power: 'on',
      color: 'kelvin:3500 saturation:0',
      brightness: 0.75,
      duration: 1.5,
    });
    this.appliedStateKey = 'final';
    this.addLog(
      'lifx',
      `Reset "${this.config.selector}" to 75% white light (kelvin:3500).`,
    );
  }

  async stopEffects(): Promise<void> {
    if (this.penaltyHoldTimer) {
      clearTimeout(this.penaltyHoldTimer);
      this.penaltyHoldTimer = null;
    }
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
