import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import { NFL_TEAMS } from './teams.js';
import { SyncEngine } from './syncEngine.js';
import type { ScoreKind, SyncConfig } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load root .env if present
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const app = express();
const PORT = Number(process.env.PORT ?? 3001);

app.use(cors());
app.use(express.json());

const engine = new SyncEngine();

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.get('/api/teams', (_req, res) => {
  res.json({ teams: NFL_TEAMS });
});

app.get('/api/config', (_req, res) => {
  res.json({ config: engine.getPublicConfig() });
});

app.put('/api/config', async (req, res) => {
  try {
    const body = req.body as Partial<SyncConfig>;
    const updated = await engine.updateConfig(body);
    res.json({ config: updated, status: engine.getStatus() });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to update config',
    });
  }
});

app.get('/api/games', async (req, res) => {
  try {
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    const games = await engine.refreshGames(date);
    res.json({ games, status: engine.getStatus() });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to load ESPN scoreboard',
      games: engine.getCachedGames(),
    });
  }
});

app.get('/api/status', (_req, res) => {
  res.json({ status: engine.getStatus(), config: engine.getPublicConfig() });
});

app.post('/api/sync/start', (_req, res) => {
  engine.start();
  res.json({ status: engine.getStatus(), config: engine.getPublicConfig() });
});

app.post('/api/sync/stop', async (_req, res) => {
  try {
    engine.stop({ resetToWhite: false });
    await engine.stopEffects();
    await engine.setIncandescentWhite('Sync Stopped');
    res.json({ status: engine.getStatus(), config: engine.getPublicConfig() });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to reset lights on stop',
      status: engine.getStatus(),
      config: engine.getPublicConfig(),
    });
  }
});

app.get('/api/lifx/lights', async (_req, res) => {
  const lifx = engine.getLifxClient();
  if (!lifx.hasToken()) {
    res.json({
      lights: [],
      selectors: [{ selector: 'all', label: 'All Lights (preview)', type: 'all' }],
      isDryRun: true,
    });
    return;
  }

  try {
    const lights = await lifx.listLights('all');
    const selectors = lifx.buildSelectorOptions(lights);
    res.json({ lights, selectors, isDryRun: false });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to reach LIFX API',
      lights: [],
      selectors: [{ selector: 'all', label: 'All Lights', type: 'all' }],
    });
  }
});

app.post('/api/lifx/apply-color', async (_req, res) => {
  try {
    await engine.applyTeamBaseColor();
    res.json({ ok: true, status: engine.getStatus() });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to apply team color',
      status: engine.getStatus(),
    });
  }
});

app.post('/api/lifx/test', async (req, res) => {
  try {
    const kind = (req.body?.kind as ScoreKind | undefined) ?? 'touchdown';
    await engine.triggerCelebration(kind);
    res.json({ ok: true, status: engine.getStatus() });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to trigger celebration',
      status: engine.getStatus(),
    });
  }
});

app.post('/api/lifx/stop-effects', async (_req, res) => {
  try {
    await engine.stopEffects();
    res.json({ ok: true, status: engine.getStatus() });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Failed to stop effects',
      status: engine.getStatus(),
    });
  }
});

app.post('/api/simulate-score', (req, res) => {
  const kind = (req.body?.kind as ScoreKind | undefined) ?? 'touchdown';
  const points =
    kind === 'touchdown'
      ? 6
      : kind === 'field_goal'
        ? 3
        : kind === 'extra_point'
          ? 1
          : 2;

  const team = engine.getActiveTeam();
  if (!team) {
    res.status(400).json({ error: 'No active team selected.' });
    return;
  }

  const fakeGame = engine.getStatus().activeGame ?? {
    id: 'sim-game',
    name: `${team.displayName} (Simulated)`,
    shortName: `${team.abbreviation} SIM`,
    date: new Date().toISOString(),
    state: 'in' as const,
    statusDetail: 'Simulated',
    statusShortDetail: 'SIM Q4 1:42',
    period: 4,
    displayClock: '1:42',
    home: { homeAway: 'home' as const, team, score: points },
    away: { homeAway: 'away' as const, team, score: 0 },
  };

  engine.scheduleCelebration(fakeGame, team, kind, points);
  res.json({ ok: true, status: engine.getStatus() });
});

app.post('/api/sync/auto-lag', async (req, res) => {
  try {
    const detectedAt =
      typeof req.body?.detectedAt === 'number' ? req.body.detectedAt : undefined;
    const label =
      typeof req.body?.label === 'string' ? req.body.label : undefined;
    const offsetSec = await engine.syncLagFromTimestamp(detectedAt, label);
    res.json({
      ok: true,
      offsetSec,
      config: engine.getPublicConfig(),
      status: engine.getStatus(),
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to auto-sync lag',
    });
  }
});

// Serve built Vite client in production
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.listen(PORT, () => {
  console.log(`LIFX Football Sync server listening on http://localhost:${PORT}`);
});
