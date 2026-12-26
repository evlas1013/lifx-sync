import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import {
  Activity,
  Clock,
  KeyRound,
  Lightbulb,
  Palette,
  RefreshCw,
  Square,
  Trophy,
  Zap,
} from 'lucide-react';
import { api } from './api';
import type {
  BaseColorMode,
  GameSummary,
  LifxSelectorOption,
  PublicSyncConfig,
  ScoreKind,
  SyncStatus,
  TeamInfo,
} from './types';

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatLiveStatus(game: GameSummary, now: number): string {
  if (
    game.state !== 'in' ||
    !game.clockRunning ||
    game.clockSeconds === undefined ||
    !game.clockSyncedAt
  ) {
    return game.statusShortDetail;
  }

  const elapsedSec = Math.max(0, Math.floor((now - game.clockSyncedAt) / 1000));
  const remaining = Math.max(0, Math.floor(game.clockSeconds - elapsedSec));
  const mins = Math.floor(remaining / 60);
  const secs = String(remaining % 60).padStart(2, '0');
  const liveClock = `${mins}:${secs}`;

  if (game.displayClock && game.statusShortDetail.includes(game.displayClock)) {
    return game.statusShortDetail.replace(game.displayClock, liveClock);
  }
  return `${liveClock} - Q${game.period}`;
}

function formatDayLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Date TBD';
  return d.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function getLocalDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

function groupGames(games: GameSummary[]): {
  today: GameSummary[];
  future: GameSummary[];
  past: GameSummary[];
} {
  const todayKey = getLocalDayKey(new Date());
  const today: GameSummary[] = [];
  const future: GameSummary[] = [];
  const past: GameSummary[] = [];

  for (const game of games) {
    const gameDate = new Date(game.date);
    const gameKey = Number.isNaN(gameDate.getTime())
      ? ''
      : getLocalDayKey(gameDate);

    if (gameKey === todayKey || game.state === 'in') {
      today.push(game);
    } else if (gameKey > todayKey || game.state === 'pre') {
      future.push(game);
    } else {
      past.push(game);
    }
  }

  const todayOrder: Record<GameSummary['state'], number> = {
    in: 0,
    pre: 1,
    post: 2,
  };
  today.sort((a, b) => {
    const diff = todayOrder[a.state] - todayOrder[b.state];
    return diff !== 0 ? diff : a.date.localeCompare(b.date);
  });
  future.sort((a, b) => a.date.localeCompare(b.date));
  past.sort((a, b) => b.date.localeCompare(a.date));

  return { today, future, past };
}

export default function App() {
  const [teams, setTeams] = useState<TeamInfo[]>([]);
  const [games, setGames] = useState<GameSummary[]>([]);
  const [selectors, setSelectors] = useState<LifxSelectorOption[]>([
    { selector: 'all', label: 'All Lights', type: 'all' },
  ]);
  const [config, setConfig] = useState<PublicSyncConfig | null>(null);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [activeTab, setActiveTab] = useState<
    'dashboard' | 'settings' | 'logs' | 'preview'
  >('dashboard');

  const loadLights = useCallback(async () => {
    try {
      const res = await api.getLights();
      setSelectors(res.selectors);
      if (res.error) setError(res.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load LIFX lights');
    }
  }, []);

  const loadGames = useCallback(async () => {
    try {
      const res = await api.getGames();
      setGames(res.games);
      setStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load NFL scoreboard');
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await api.getStatus();
      setStatus(res.status);
      setConfig(res.config);
    } catch {
      // Ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const [teamsRes, statusRes] = await Promise.all([
          api.getTeams(),
          api.getStatus(),
        ]);
        setTeams(teamsRes.teams);
        setStatus(statusRes.status);
        setConfig(statusRes.config);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not reach backend server');
      }
      await Promise.all([loadGames(), loadLights()]);
    })();
  }, [loadGames, loadLights]);

  // Tick local clock every 1s so live game clocks count down smoothly between polls
  useEffect(() => {
    const id = setInterval(() => {
      void refreshStatus();
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [refreshStatus]);

  // Keep the scoreboard list refreshed whenever sync polls ESPN
  useEffect(() => {
    if (!status?.lastPollAt) return;
    setGames((prev) => {
      if (!status.activeGame) return prev;
      const idx = prev.findIndex((g) => g.id === status.activeGame!.id);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = status.activeGame;
      return next;
    });
  }, [status?.lastPollAt, status?.activeGame]);

  const activeTeam =
    status?.activeTeam ??
    teams.find((t) => t.abbreviation === config?.selectedTeamAbbr) ?? {
      abbreviation: 'KC',
      displayName: 'Kansas City Chiefs',
      shortDisplayName: 'Chiefs',
      name: 'Chiefs',
      location: 'Kansas City',
      primaryColor: '#E31837',
      secondaryColor: '#FFB81C',
    };

  const rootStyle = {
    '--accent': activeTeam.primaryColor,
    '--accent-2': activeTeam.secondaryColor,
  } as CSSProperties;

  async function updateConfig(patch: Record<string, unknown>, label?: string) {
    setError(null);
    if (label) setBusy(label);
    try {
      const res = await api.updateConfig(patch);
      setConfig(res.config);
      setStatus(res.status);
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
      return null;
    } finally {
      if (label) setBusy(null);
    }
  }

  async function handleSaveToken() {
    const trimmed = tokenInput.trim();
    if (!trimmed) return;
    const res = await updateConfig({ lifxToken: trimmed }, 'token');
    if (res) {
      setTokenInput('');
      await loadLights();
    }
  }

  async function handleClearToken() {
    const res = await updateConfig({ lifxToken: '' }, 'token');
    if (res) {
      await loadLights();
    }
  }

  async function handleToggleSync() {
    setError(null);
    setBusy('sync');
    try {
      const res = status?.running ? await api.stopSync() : await api.startSync();
      setStatus(res.status);
      setConfig(res.config);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle sync');
    } finally {
      setBusy(null);
    }
  }

  async function handleTest(kind: ScoreKind) {
    setError(null);
    setBusy(`test-${kind}`);
    try {
      const res = await api.testCelebration(kind);
      setStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Celebration test failed');
    } finally {
      setBusy(null);
    }
  }

  async function handleApplyColor() {
    setError(null);
    setBusy('apply');
    try {
      const res = await api.applyTeamColor();
      setStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply team color');
    } finally {
      setBusy(null);
    }
  }

  async function handleStopEffects() {
    setError(null);
    setBusy('stop');
    try {
      const res = await api.stopEffects();
      setStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stop effects');
    } finally {
      setBusy(null);
    }
  }

  async function handleSimulateDelayed() {
    setError(null);
    setBusy('sim');
    try {
      const res = await api.simulateScore('touchdown');
      setStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed');
    } finally {
      setBusy(null);
    }
  }

  async function handleAutoSyncLag(detectedAt?: number, label?: string) {
    setError(null);
    setBusy('lag');
    try {
      const res = await api.autoSyncLag(detectedAt, label);
      setConfig(res.config);
      setStatus(res.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to auto-sync TV lag');
    } finally {
      setBusy(null);
    }
  }

  async function handleToggleGroup(groupSelector: string) {
    const groupOptions = selectors.filter((s) => s.type === 'group');
    const allGroupSelectors = groupOptions.map((g) => g.selector);
    const currentSelector = config?.selector ?? 'all';

    let activeSet: Set<string>;
    if (currentSelector === 'all') {
      activeSet = new Set(allGroupSelectors);
    } else {
      activeSet = new Set(
        currentSelector
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    }

    if (activeSet.has(groupSelector)) {
      activeSet.delete(groupSelector);
    } else {
      activeSet.add(groupSelector);
    }

    const nextList = allGroupSelectors.filter((sel) => activeSet.has(sel));
    if (nextList.length === 0) {
      // Keep at least one group selected so we never send an empty selector
      return;
    }
    const nextSelector =
      nextList.length === allGroupSelectors.length ? 'all' : nextList.join(',');
    await updateConfig({ selector: nextSelector });
  }

  async function handleSelectGame(game: GameSummary, followAbbr?: string) {
    const abbr =
      followAbbr ??
      (game.home.team.abbreviation === config?.selectedTeamAbbr
        ? game.home.team.abbreviation
        : game.away.team.abbreviation === config?.selectedTeamAbbr
          ? game.away.team.abbreviation
          : game.home.team.abbreviation);

    await updateConfig({
      selectedGameId: game.id,
      selectedTeamAbbr: abbr,
      followTeamAbbr: abbr,
    });
  }

  const preview = status?.preview ?? {
    color: activeTeam.primaryColor,
    secondaryColor: activeTeam.secondaryColor,
    brightness: config?.brightness ?? 0.75,
    effect: 'solid' as const,
    effectLabel: `${activeTeam.shortDisplayName} Primary`,
    effectUntil: null,
  };

  const bulbStyle = {
    '--bulb-color': preview.color,
    '--bulb-secondary': preview.secondaryColor,
    '--bulb-opacity': String(Math.max(0.35, preview.brightness)),
  } as CSSProperties;

  return (
    <div className="app-shell" style={rootStyle}>
      <header className="header">
        <div className="brand">
          <div className="brand-icon">
            <Lightbulb size={22} />
          </div>
          <div>
            <h1>LIFX Football Sync</h1>
            <p>Live NFL team colors &amp; score celebrations</p>
          </div>
        </div>

        <div className="header-actions">
          <span className={`pill ${status?.isDryRun ? 'preview' : 'live'}`}>
            <span className="dot" />
            {status?.isDryRun ? 'Preview Mode (No Token)' : 'LIFX Connected'}
          </span>

          <span className={`pill ${status?.running ? 'live' : ''}`}>
            <span className="dot" />
            {status?.running ? 'Syncing Live' : 'Sync Idle'}
          </span>

          {status?.running && (
            <button
              className="btn btn-stop"
              onClick={handleToggleSync}
              disabled={busy === 'sync'}
            >
              <Square size={15} />
              Stop Sync
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="banner-error">
          <span>{error}</span>
          <button className="btn btn-sm" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <nav className="tabs-bar" aria-label="Dashboard views">
        <button
          className={`tab-btn ${activeTab === 'dashboard' ? 'active' : ''}`}
          onClick={() => setActiveTab('dashboard')}
        >
          <Trophy size={15} /> Dashboard
        </button>
        <button
          className={`tab-btn ${activeTab === 'settings' ? 'active' : ''}`}
          onClick={() => setActiveTab('settings')}
        >
          <KeyRound size={15} /> Settings
        </button>
        <button
          className={`tab-btn ${activeTab === 'logs' ? 'active' : ''}`}
          onClick={() => setActiveTab('logs')}
        >
          <Activity size={15} /> Event Log
        </button>
        <button
          className={`tab-btn ${activeTab === 'preview' ? 'active' : ''}`}
          onClick={() => setActiveTab('preview')}
        >
          <Zap size={15} /> Preview &amp; Tests
        </button>
      </nav>

      {activeTab === 'dashboard' && (
        <main className="stack">
          <section className="card lag-bar-card">
            <div className="lag-bar-info">
              <div className="lag-bar-title">
                {status?.activeGame
                  ? `${status.activeGame.away.team.abbreviation} ${status.activeGame.away.score} - ${status.activeGame.home.score} ${status.activeGame.home.team.abbreviation} · ${formatLiveStatus(status.activeGame, now)}`
                  : `Following ${activeTeam.displayName}`}
              </div>
              <div className="card-subtitle">
                Current TV delay offset:{' '}
                <strong>{config?.broadcastDelaySec ?? 0}s</strong>
                {status?.activeGame?.downDistanceText
                  ? ` · ${status.activeGame.downDistanceText}`
                  : status?.lastScoreEvent
                    ? ` · Last score: ${status.lastScoreEvent.label}`
                    : ' · Waiting for a scoring play to auto-sync lag'}
              </div>
            </div>

            <div className="lag-bar-actions">
              <button
                className={`btn btn-sm ${
                  config?.followPossession ? 'btn-primary' : ''
                }`}
                onClick={() =>
                  updateConfig({ followPossession: !config?.followPossession })
                }
                title="Automatically switch lights to whichever team currently has the ball"
              >
                🏈 {config?.followPossession ? 'Following Ball' : 'Follow the Ball'}
              </button>

              <button
                className="btn auto-lag-btn"
                onClick={() => handleAutoSyncLag()}
                disabled={!status?.lastScoreEvent || busy === 'lag'}
                title={
                  status?.lastScoreEvent
                    ? `Measure time since: ${status.lastScoreEvent.label}`
                    : 'Wait for a scoring play to auto-sync TV lag'
                }
              >
                <Clock size={15} />
                {status?.lastScoreEvent
                  ? `Update Lag · Saw It on TV (${Math.min(
                      120,
                      Math.max(
                        0,
                        Math.round(
                          (now - status.lastScoreEvent.detectedAt) / 1000,
                        ),
                      ),
                    )}s ago)`
                  : 'Update Lag'}
              </button>
            </div>
          </section>

          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">
                  <Trophy size={17} /> NFL Scoreboard
                </h2>
                <p className="card-subtitle">
                  {status?.lastPollAt
                    ? `Updated ${formatTime(status.lastPollAt)} via ESPN`
                    : 'Loading ESPN live scoreboard...'}
                </p>
              </div>
              <button className="btn btn-sm" onClick={loadGames}>
                <RefreshCw size={14} /> Refresh
              </button>
            </div>

            {games.length === 0 ? (
              <div className="empty-state">
                No games returned by ESPN right now. You can pick any team in
                Settings or test celebrations in Preview &amp; Tests.
              </div>
            ) : (
              <div className="games-list">
                {(() => {
                  const grouped = groupGames(games);
                  const sections: Array<{
                    key: string;
                    title: string;
                    items: GameSummary[];
                  }> = [
                    { key: 'today', title: "Today's Games", items: grouped.today },
                    { key: 'future', title: 'Future Games', items: grouped.future },
                    { key: 'past', title: 'Past Games', items: grouped.past },
                  ].filter((section) => section.items.length > 0);

                  return sections.map((section) => (
                    <div key={section.key} className="games-section">
                      <div className={`games-section-header ${section.key}`}>
                        <span>{section.title}</span>
                        <span className="games-section-count">
                          {section.items.length}
                        </span>
                      </div>

                      {(() => {
                        const slotMap = new Map<string, number>();
                        let nextSlot = 0;

                        return section.items.map((game, idx) => {
                          const prevGame = idx > 0 ? section.items[idx - 1] : null;
                          const currDayKey = (() => {
                            const d = new Date(game.date);
                            return Number.isNaN(d.getTime()) ? '' : getLocalDayKey(d);
                          })();
                          const prevDayKey = prevGame
                            ? (() => {
                                const d = new Date(prevGame.date);
                                return Number.isNaN(d.getTime()) ? '' : getLocalDayKey(d);
                              })()
                            : null;
                          const showDayDivider =
                            section.key !== 'today' && currDayKey !== prevDayKey;

                          const slotKey = game.date || currDayKey;
                          if (!slotMap.has(slotKey)) {
                            slotMap.set(slotKey, nextSlot % 4);
                            nextSlot += 1;
                          }
                          const slotIndex = slotMap.get(slotKey) ?? 0;

                          const selected = config?.selectedGameId === game.id;
                          const followHome =
                            selected &&
                            config?.followTeamAbbr === game.home.team.abbreviation;
                          const followAway =
                            selected &&
                            config?.followTeamAbbr === game.away.team.abbreviation;

                          return (
                            <div key={game.id} className="game-entry">
                              {showDayDivider && (
                                <div className="day-divider">
                                  <span>{formatDayLabel(game.date)}</span>
                                </div>
                              )}
                              <div
                                className={`game-row slot-${slotIndex} ${
                                  selected ? 'selected' : ''
                                }`}
                                onClick={() => handleSelectGame(game)}
                              >
                                <div className="game-meta">
                                  <span className="game-meta-left">
                                    <span>{game.venue ?? game.shortName}</span>
                                    {(game.broadcasts?.length ?? 0) > 0 && (
                                      <span className="broadcast-badges">
                                        {game.broadcasts!.map((b) => (
                                          <span
                                            key={b}
                                            className={`broadcast-chip ${
                                              b === 'NFL+' ? 'unavailable' : ''
                                            }`}
                                          >
                                            {b}
                                          </span>
                                        ))}
                                      </span>
                                    )}
                                  </span>
                                  <span className={`badge-state ${game.state}`}>
                                    {game.state === 'in' ? 'LIVE · ' : ''}
                                    {formatLiveStatus(game, now)}
                                  </span>
                                </div>

                                {[game.away, game.home].map((side) => {
                                  const isFollowed =
                                    side.homeAway === 'home' ? followHome : followAway;
                                  return (
                                    <div key={side.team.abbreviation} className="team-line">
                                      {side.team.logo ? (
                                        <img
                                          src={side.team.logo}
                                          alt={side.team.abbreviation}
                                          className="team-logo"
                                        />
                                      ) : (
                                        <span
                                          className="team-color-dot"
                                          style={{ background: side.team.primaryColor }}
                                        />
                                      )}
                                      <span className="team-name">
                                        {side.team.displayName}
                                        {game.state === 'in' &&
                                          game.possessionTeamAbbr ===
                                            side.team.abbreviation && (
                                            <span
                                              className="possession-icon"
                                              title="Has the ball"
                                            >
                                              {' '}
                                              🏈
                                            </span>
                                          )}
                                      </span>
                                      <button
                                        className={`follow-chip ${
                                          isFollowed ? 'active' : ''
                                        }`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void handleSelectGame(
                                            game,
                                            side.team.abbreviation,
                                          );
                                        }}
                                      >
                                        {isFollowed ? 'Following' : 'Follow'}
                                      </button>
                                      <span className="team-score">{side.score}</span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  ));
                })()}
              </div>
            )}
          </section>
        </main>
      )}

      {activeTab === 'preview' && (
        <main className="stack">
          {/* Bulb Preview & Celebration Tester */}
          <section className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">
                  <Zap size={17} /> Live Bulb Preview &amp; Tests
                </h2>
                <p className="card-subtitle">
                  {status?.activeGame
                    ? `Tracking ${status.activeGame.away.team.abbreviation} ${status.activeGame.away.score} - ${status.activeGame.home.score} ${status.activeGame.home.team.abbreviation} (${formatLiveStatus(status.activeGame, now)})`
                    : `Following ${activeTeam.displayName}`}
                </p>
              </div>
              <button
                className="btn btn-sm"
                onClick={handleStopEffects}
                disabled={busy === 'stop'}
              >
                <Square size={13} /> Stop Effects
              </button>
            </div>

            <div className="preview-stage">
              <div className="bulb-wrap">
                <div
                  className={`bulb-orb ${
                    preview.effect !== 'solid' ? `effect-${preview.effect}` : ''
                  }`}
                  style={bulbStyle}
                />
              </div>

              <div className="preview-info">
                <div className="preview-label">{preview.effectLabel}</div>
                <div className="preview-meta">
                  Target: <strong>{config?.selector ?? 'all'}</strong> &middot;
                  Brightness:{' '}
                  <strong>{Math.round((config?.brightness ?? 0.75) * 100)}%</strong>
                  {config?.broadcastDelaySec
                    ? ` · Delay: ${config.broadcastDelaySec}s`
                    : ''}
                </div>
                <div className="swatches">
                  <span className="swatch">
                    <span
                      className="swatch-dot"
                      style={{ background: activeTeam.primaryColor }}
                    />
                    {activeTeam.primaryColor}
                  </span>
                  <span className="swatch">
                    <span
                      className="swatch-dot"
                      style={{ background: activeTeam.secondaryColor }}
                    />
                    {activeTeam.secondaryColor}
                  </span>
                </div>
              </div>
            </div>

            <div className="test-grid">
              <button
                className="btn btn-primary btn-sm"
                onClick={() => handleTest('touchdown')}
                disabled={busy === 'test-touchdown'}
              >
                🏈 Touchdown (+6)
              </button>
              <button
                className="btn btn-sm"
                onClick={() => handleTest('field_goal')}
                disabled={busy === 'test-field_goal'}
              >
                🥅 Field Goal (+3)
              </button>
              <button
                className="btn btn-sm"
                onClick={() => handleTest('extra_point')}
                disabled={busy === 'test-extra_point'}
              >
                ✨ Extra Point (+1)
              </button>
              <button
                className="btn btn-sm"
                onClick={handleApplyColor}
                disabled={busy === 'apply'}
              >
                <Palette size={14} /> Apply Team Color
              </button>
              <button
                className="btn btn-sm"
                onClick={() => handleTest('opponent_score')}
                disabled={busy === 'test-opponent_score'}
              >
                Opponent Pulse
              </button>
              <button
                className="btn btn-sm"
                onClick={handleSimulateDelayed}
                disabled={busy === 'sim'}
                title="Tests the full score queue including your broadcast delay offset"
              >
                <Clock size={14} /> Simulate TD
              </button>
              <button
                className="btn btn-sm auto-lag-btn"
                onClick={() => handleTest('penalty')}
                disabled={busy === 'test-penalty'}
                title="Fades lights to solid penalty yellow, holds 10s, then fades back to team colors"
              >
                🚩 Flag on Play
              </button>
            </div>
          </section>
        </main>
      )}

      {activeTab === 'logs' && (
        <main className="stack">
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Activity size={17} /> Event Log
              </h2>
              <span className="card-subtitle">
                {status?.logs.length ?? 0} events
              </span>
            </div>

            {(status?.pendingCelebrations.length ?? 0) > 0 && (
              <div className="pending-box">
                {status!.pendingCelebrations.map((p) => {
                  const secLeft = Math.max(
                    0,
                    Math.ceil((p.triggerAt - now) / 1000),
                  );
                  return (
                    <div key={p.id}>
                      ⏳ Queued: <strong>{p.description}</strong> firing in{' '}
                      <strong>{secLeft}s</strong>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="log-list log-list-tall">
              {(status?.logs ?? []).map((entry) => (
                <div key={entry.id} className={`log-item ${entry.level}`}>
                  <span className="log-time">{formatTime(entry.timestamp)}</span>
                  <span>{entry.message}</span>
                  {entry.level === 'score' && entry.detectedAt && (
                    <button
                      className="btn btn-sm auto-lag-btn"
                      onClick={() =>
                        handleAutoSyncLag(entry.detectedAt, entry.message)
                      }
                      disabled={busy === 'lag'}
                      title="Set Broadcast Delay Offset to the time elapsed since this play appeared"
                    >
                      Sync Lag
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        </main>
      )}

      {activeTab === 'settings' && (
        <main className="stack">
          {/* LIFX Connection & Settings */}
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">
                  <KeyRound size={17} /> LIFX &amp; Sync Settings
                </h2>
                <p className="card-subtitle">
                  {import.meta.env.VITE_STATIC_MODE === 'true' ? (
                    <>Saved privately in your browser (<code>localStorage</code>)</>
                  ) : (
                    <>Saved locally in <code>server/data/config.json</code></>
                  )}
                </p>
              </div>
              <button className="btn btn-sm" onClick={loadLights}>
                <RefreshCw size={14} /> Bulbs
              </button>
            </div>

            <div className="field">
              <label>
                LIFX Personal Access Token
                <a
                  href="https://cloud.lifx.com/settings"
                  target="_blank"
                  rel="noreferrer"
                >
                  Get token ↗
                </a>
              </label>
              <div className="input-row">
                <input
                  className="input"
                  type="password"
                  placeholder={
                    config?.hasToken
                      ? `Saved (${config.maskedToken})`
                      : 'Paste your LIFX token here...'
                  }
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                />
                <button
                  className="btn btn-primary btn-sm"
                  onClick={handleSaveToken}
                  disabled={!tokenInput.trim() || busy === 'token'}
                >
                  Save
                </button>
                {config?.tokenSource === 'ui' && (
                  <button
                    className="btn btn-sm"
                    onClick={handleClearToken}
                    disabled={busy === 'token'}
                  >
                    Clear
                  </button>
                )}
              </div>
              {config?.tokenSource === 'env' && (
                <small>Loaded from your .env file (LIFX_API_TOKEN).</small>
              )}
            </div>

            <div className="row-2">
              <div className="field">
                <label>Team</label>
                <select
                  className="select"
                  value={config?.selectedTeamAbbr ?? 'KC'}
                  onChange={(e) =>
                    updateConfig({
                      selectedTeamAbbr: e.target.value,
                      followTeamAbbr: e.target.value,
                      selectedGameId: null,
                    })
                  }
                >
                  {teams.map((t) => (
                    <option key={t.abbreviation} value={t.abbreviation}>
                      {t.displayName} ({t.abbreviation})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label>Target Bulbs</label>
                <select
                  className="select"
                  value={config?.selector ?? 'all'}
                  onChange={(e) => updateConfig({ selector: e.target.value })}
                >
                  {selectors.map((opt) => (
                    <option key={opt.selector} value={opt.selector}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {(() => {
              const groupOptions = selectors.filter((s) => s.type === 'group');
              if (groupOptions.length === 0) return null;
              const currentSel = config?.selector ?? 'all';
              const activeParts =
                currentSel === 'all'
                  ? new Set(groupOptions.map((g) => g.selector))
                  : new Set(
                      currentSel
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    );

              return (
                <div className="field">
                  <label>
                    <span>Active Light Groups</span>
                    <span className="group-quick-actions">
                      <button
                        type="button"
                        className="group-link-btn"
                        onClick={() => updateConfig({ selector: 'all' })}
                      >
                        All On
                      </button>
                    </span>
                  </label>
                  <div className="group-toggle-grid">
                    {groupOptions.map((grp) => {
                      const isOn = activeParts.has(grp.selector);
                      const cleanName = grp.label
                        .replace(/^Group:\s*/i, '')
                        .replace(/\s*\(\d+\)$/, '');
                      return (
                        <button
                          key={grp.selector}
                          type="button"
                          className={`group-toggle-chip ${isOn ? 'active' : ''}`}
                          onClick={() => void handleToggleGroup(grp.selector)}
                        >
                          <span className="group-toggle-dot" />
                          <span className="group-toggle-name">{cleanName}</span>
                          {grp.count !== undefined && (
                            <span className="group-toggle-count">
                              {grp.count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <small>
                    Toggle which rooms/groups react to live games.
                  </small>
                </div>
              );
            })()}

            <div className="row-2">
              <div className="field">
                <label>Base Light Color</label>
                <select
                  className="select"
                  value={config?.baseColorMode ?? 'split'}
                  onChange={(e) =>
                    updateConfig({
                      baseColorMode: e.target.value as BaseColorMode,
                    })
                  }
                >
                  <option value="split">
                    Split ({config?.primarySplitPercent ?? 75}% Primary /{' '}
                    {100 - (config?.primarySplitPercent ?? 75)}% Secondary)
                  </option>
                  <option value="primary">100% Team Primary</option>
                  <option value="secondary">100% Team Secondary</option>
                  <option value="keep">Keep Current Color</option>
                </select>
              </div>

              <div className="field">
                <label>
                  <span>ESPN Poll Interval</span>
                  <span>Every {config?.pollIntervalSec ?? 15}s</span>
                </label>
                <input
                  className="range"
                  type="range"
                  min={1}
                  max={30}
                  step={1}
                  value={config?.pollIntervalSec ?? 15}
                  onChange={(e) =>
                    updateConfig({ pollIntervalSec: Number(e.target.value) })
                  }
                />
                <small>
                  Lower = faster reaction &amp; less timing variability. Very
                  aggressive polling (&lt;3s) may hit unofficial ESPN limits.
                </small>
              </div>
            </div>

            {(config?.baseColorMode ?? 'split') === 'split' && (
              <div className="field">
                <label>
                  <span>Primary / Secondary Split</span>
                  <span>
                    {config?.primarySplitPercent ?? 75}% Primary /{' '}
                    {100 - (config?.primarySplitPercent ?? 75)}% Secondary
                  </span>
                </label>
                <input
                  className="range"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={config?.primarySplitPercent ?? 75}
                  onChange={(e) =>
                    updateConfig({
                      primarySplitPercent: Number(e.target.value),
                    })
                  }
                />
                <div className="split-preview-bar" aria-hidden="true">
                  <div
                    className="split-preview-primary"
                    style={{
                      width: `${config?.primarySplitPercent ?? 75}%`,
                      background: activeTeam.primaryColor,
                    }}
                  />
                  <div
                    className="split-preview-secondary"
                    style={{
                      width: `${100 - (config?.primarySplitPercent ?? 75)}%`,
                      background: activeTeam.secondaryColor,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="field">
              <label>
                <span>Brightness</span>
                <span>{Math.round((config?.brightness ?? 0.75) * 100)}%</span>
              </label>
              <input
                className="range"
                type="range"
                min={0.1}
                max={1}
                step={0.05}
                value={config?.brightness ?? 0.75}
                onChange={(e) =>
                  updateConfig({ brightness: Number(e.target.value) })
                }
              />
            </div>

            <div className="field">
              <label>
                <span>Broadcast Delay Offset</span>
                <span>{config?.broadcastDelaySec ?? 0}s</span>
              </label>
              <input
                className="range"
                type="range"
                min={0}
                max={120}
                step={1}
                value={config?.broadcastDelaySec ?? 0}
                onChange={(e) =>
                  updateConfig({ broadcastDelaySec: Number(e.target.value) })
                }
              />
              <div className="auto-lag-row">
                <small>
                  Delays animations so lights don&apos;t spoil plays ahead of
                  your TV.
                </small>
                <button
                  className="btn btn-sm auto-lag-btn"
                  onClick={() => handleAutoSyncLag()}
                  disabled={!status?.lastScoreEvent || busy === 'lag'}
                  title={
                    status?.lastScoreEvent
                      ? `Measure time since: ${status.lastScoreEvent.label}`
                      : 'Wait for a scoring play (or click Simulate TD) to auto-sync lag'
                  }
                >
                  <Clock size={13} />
                  {status?.lastScoreEvent
                    ? `I Just Saw It on TV (${Math.min(
                        120,
                        Math.max(
                          0,
                          Math.round(
                            (now - status.lastScoreEvent.detectedAt) / 1000,
                          ),
                        ),
                      )}s ago)`
                    : 'Auto-Sync TV Lag'}
                </button>
              </div>
            </div>

            <div className="field">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={config?.autoApplyBaseColor ?? true}
                  onChange={(e) =>
                    updateConfig({ autoApplyBaseColor: e.target.checked })
                  }
                />
                Apply team color automatically when Sync starts
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={config?.celebrateOpponentScore ?? false}
                  onChange={(e) =>
                    updateConfig({ celebrateOpponentScore: e.target.checked })
                  }
                />
                Dim and pulse in opponent&apos;s colors when they score
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={config?.followPossession ?? false}
                  onChange={(e) =>
                    updateConfig({ followPossession: e.target.checked })
                  }
                />
                Follow whichever team has the ball (possession mode)
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={config?.flashOnPenalty ?? true}
                  onChange={(e) =>
                    updateConfig({ flashOnPenalty: e.target.checked })
                  }
                />
                Fade to solid yellow (hold 10s) when a penalty flag is thrown
              </label>
            </div>
          </div>
        </main>
      )}
    </div>
  );
}
