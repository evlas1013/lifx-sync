import { findTeamByAbbr, normalizeTeamAbbr } from './teams.js';
import type {
  GameCompetitor,
  GameState,
  GameSummary,
  LastPlayInfo,
  TeamInfo,
} from './types.js';

const SCOREBOARD_URL =
  'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';

interface EspnTeamRaw {
  id?: string;
  abbreviation?: string;
  displayName?: string;
  shortDisplayName?: string;
  name?: string;
  location?: string;
  color?: string;
  alternateColor?: string;
  logo?: string;
}

interface EspnCompetitorRaw {
  homeAway?: 'home' | 'away';
  score?: string;
  winner?: boolean;
  team?: EspnTeamRaw;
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
    venue?: {
      fullName?: string;
    };
    competitors?: EspnCompetitorRaw[];
    broadcasts?: Array<{
      names?: string[];
    }>;
    geoBroadcasts?: Array<{
      media?: {
        shortName?: string;
      };
    }>;
    situation?: {
      possession?: string;
      downDistanceText?: string;
      lastPlay?: {
        id?: string;
        text?: string;
        penalty?: unknown;
        type?: {
          text?: string;
        };
      };
    };
  }>;
}

interface EspnScoreboardResponse {
  events?: EspnEventRaw[];
}

function normalizeHex(hex: string | undefined, fallback: string): string {
  if (!hex) return fallback;
  const clean = hex.replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toUpperCase()}`;
  }
  return fallback;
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
    primaryColor:
      known?.primaryColor ?? normalizeHex(raw.team?.color, '#E31837'),
    secondaryColor:
      known?.secondaryColor ??
      normalizeHex(raw.team?.alternateColor, '#FFB81C'),
    logo: raw.team?.logo,
  };

  return {
    homeAway: raw.homeAway === 'home' ? 'home' : 'away',
    team,
    score: Number.parseInt(raw.score ?? '0', 10) || 0,
    winner: raw.winner,
  };
}

export async function fetchNflScoreboard(date?: string): Promise<GameSummary[]> {
  const url = date
    ? `${SCOREBOARD_URL}?dates=${encodeURIComponent(date)}`
    : SCOREBOARD_URL;

  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'LIFX-Football-Sync/1.0',
    },
  });

  if (!response.ok) {
    throw new Error(`ESPN scoreboard error: HTTP ${response.status}`);
  }

  const data = (await response.json()) as EspnScoreboardResponse;
  const events = data.events ?? [];

  const games: GameSummary[] = [];

  for (const event of events) {
    const competition = event.competitions?.[0];
    const competitors = competition?.competitors ?? [];
    const homeRaw = competitors.find((c) => c.homeAway === 'home');
    const awayRaw = competitors.find((c) => c.homeAway === 'away');
    if (!homeRaw || !awayRaw) continue;

    const home = mapCompetitor(homeRaw);
    const away = mapCompetitor(awayRaw);
    const situation = competition?.situation;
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
      name: event.name ?? `${awayRaw.team?.displayName ?? ''} at ${homeRaw.team?.displayName ?? ''}`,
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
      venue: competition?.venue?.fullName,
      broadcasts: extractAllowedBroadcasts(competition),
      possessionTeamAbbr,
      downDistanceText: situation?.downDistanceText,
      lastPlay,
    });
  }

  // Sort live games first, then most recent games at the top
  const order: Record<GameState, number> = { in: 0, pre: 1, post: 2 };
  games.sort((a, b) => {
    const diff = order[a.state] - order[b.state];
    if (diff !== 0) return diff;
    return b.date.localeCompare(a.date);
  });

  return games;
}
