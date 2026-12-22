import type { TeamInfo } from './types.js';

export const NFL_TEAMS: TeamInfo[] = [
  { abbreviation: 'ARI', displayName: 'Arizona Cardinals', shortDisplayName: 'Cardinals', name: 'Cardinals', location: 'Arizona', primaryColor: '#97233F', secondaryColor: '#FFB612' },
  { abbreviation: 'ATL', displayName: 'Atlanta Falcons', shortDisplayName: 'Falcons', name: 'Falcons', location: 'Atlanta', primaryColor: '#A71930', secondaryColor: '#000000' },
  { abbreviation: 'BAL', displayName: 'Baltimore Ravens', shortDisplayName: 'Ravens', name: 'Ravens', location: 'Baltimore', primaryColor: '#241773', secondaryColor: '#9E7C0C' },
  { abbreviation: 'BUF', displayName: 'Buffalo Bills', shortDisplayName: 'Bills', name: 'Bills', location: 'Buffalo', primaryColor: '#00338D', secondaryColor: '#C60C30' },
  { abbreviation: 'CAR', displayName: 'Carolina Panthers', shortDisplayName: 'Panthers', name: 'Panthers', location: 'Carolina', primaryColor: '#0085CA', secondaryColor: '#101820' },
  { abbreviation: 'CHI', displayName: 'Chicago Bears', shortDisplayName: 'Bears', name: 'Bears', location: 'Chicago', primaryColor: '#0B162A', secondaryColor: '#C83803' },
  { abbreviation: 'CIN', displayName: 'Cincinnati Bengals', shortDisplayName: 'Bengals', name: 'Bengals', location: 'Cincinnati', primaryColor: '#FB4F14', secondaryColor: '#000000' },
  { abbreviation: 'CLE', displayName: 'Cleveland Browns', shortDisplayName: 'Browns', name: 'Browns', location: 'Cleveland', primaryColor: '#311D00', secondaryColor: '#FF3C00' },
  { abbreviation: 'DAL', displayName: 'Dallas Cowboys', shortDisplayName: 'Cowboys', name: 'Cowboys', location: 'Dallas', primaryColor: '#003594', secondaryColor: '#869397' },
  { abbreviation: 'DEN', displayName: 'Denver Broncos', shortDisplayName: 'Broncos', name: 'Broncos', location: 'Denver', primaryColor: '#FB4F14', secondaryColor: '#002244' },
  { abbreviation: 'DET', displayName: 'Detroit Lions', shortDisplayName: 'Lions', name: 'Lions', location: 'Detroit', primaryColor: '#0076B6', secondaryColor: '#B0B7BC' },
  { abbreviation: 'GB', displayName: 'Green Bay Packers', shortDisplayName: 'Packers', name: 'Packers', location: 'Green Bay', primaryColor: '#203731', secondaryColor: '#FFB612' },
  { abbreviation: 'HOU', displayName: 'Houston Texans', shortDisplayName: 'Texans', name: 'Texans', location: 'Houston', primaryColor: '#03202F', secondaryColor: '#A71930' },
  { abbreviation: 'IND', displayName: 'Indianapolis Colts', shortDisplayName: 'Colts', name: 'Colts', location: 'Indianapolis', primaryColor: '#002C5F', secondaryColor: '#A2AAAD' },
  { abbreviation: 'JAX', displayName: 'Jacksonville Jaguars', shortDisplayName: 'Jaguars', name: 'Jaguars', location: 'Jacksonville', primaryColor: '#006778', secondaryColor: '#D7A22A' },
  { abbreviation: 'KC', displayName: 'Kansas City Chiefs', shortDisplayName: 'Chiefs', name: 'Chiefs', location: 'Kansas City', primaryColor: '#E31837', secondaryColor: '#FFB81C' },
  { abbreviation: 'LV', displayName: 'Las Vegas Raiders', shortDisplayName: 'Raiders', name: 'Raiders', location: 'Las Vegas', primaryColor: '#A5ACAF', secondaryColor: '#000000' },
  { abbreviation: 'LAC', displayName: 'Los Angeles Chargers', shortDisplayName: 'Chargers', name: 'Chargers', location: 'Los Angeles', primaryColor: '#0080C6', secondaryColor: '#FFC20E' },
  { abbreviation: 'LAR', displayName: 'Los Angeles Rams', shortDisplayName: 'Rams', name: 'Rams', location: 'Los Angeles', primaryColor: '#003594', secondaryColor: '#FFA300' },
  { abbreviation: 'MIA', displayName: 'Miami Dolphins', shortDisplayName: 'Dolphins', name: 'Dolphins', location: 'Miami', primaryColor: '#008E97', secondaryColor: '#FC4C02' },
  { abbreviation: 'MIN', displayName: 'Minnesota Vikings', shortDisplayName: 'Vikings', name: 'Vikings', location: 'Minnesota', primaryColor: '#4F2683', secondaryColor: '#FFC62F' },
  { abbreviation: 'NE', displayName: 'New England Patriots', shortDisplayName: 'Patriots', name: 'Patriots', location: 'New England', primaryColor: '#002244', secondaryColor: '#C60C30' },
  { abbreviation: 'NO', displayName: 'New Orleans Saints', shortDisplayName: 'Saints', name: 'Saints', location: 'New Orleans', primaryColor: '#D3BC8D', secondaryColor: '#101820' },
  { abbreviation: 'NYG', displayName: 'New York Giants', shortDisplayName: 'Giants', name: 'Giants', location: 'New York', primaryColor: '#0B2265', secondaryColor: '#A71930' },
  { abbreviation: 'NYJ', displayName: 'New York Jets', shortDisplayName: 'Jets', name: 'Jets', location: 'New York', primaryColor: '#125740', secondaryColor: '#FFFFFF' },
  { abbreviation: 'PHI', displayName: 'Philadelphia Eagles', shortDisplayName: 'Eagles', name: 'Eagles', location: 'Philadelphia', primaryColor: '#004C54', secondaryColor: '#A5ACAF' },
  { abbreviation: 'PIT', displayName: 'Pittsburgh Steelers', shortDisplayName: 'Steelers', name: 'Steelers', location: 'Pittsburgh', primaryColor: '#FFB612', secondaryColor: '#101820' },
  { abbreviation: 'SF', displayName: 'San Francisco 49ers', shortDisplayName: '49ers', name: '49ers', location: 'San Francisco', primaryColor: '#AA0000', secondaryColor: '#B3995D' },
  { abbreviation: 'SEA', displayName: 'Seattle Seahawks', shortDisplayName: 'Seahawks', name: 'Seahawks', location: 'Seattle', primaryColor: '#002244', secondaryColor: '#69BE28' },
  { abbreviation: 'TB', displayName: 'Tampa Bay Buccaneers', shortDisplayName: 'Buccaneers', name: 'Buccaneers', location: 'Tampa Bay', primaryColor: '#D50A0A', secondaryColor: '#FF7900' },
  { abbreviation: 'TEN', displayName: 'Tennessee Titans', shortDisplayName: 'Titans', name: 'Titans', location: 'Tennessee', primaryColor: '#0C2340', secondaryColor: '#4B92DB' },
  { abbreviation: 'WAS', displayName: 'Washington Commanders', shortDisplayName: 'Commanders', name: 'Commanders', location: 'Washington', primaryColor: '#5A1414', secondaryColor: '#FFB612' },
];

const TEAM_MAP = new Map<string, TeamInfo>(
  NFL_TEAMS.map((t) => [t.abbreviation.toUpperCase(), t]),
);

// ESPN occasionally uses alternate abbreviations (e.g. WSH instead of WAS)
const ALIAS_MAP: Record<string, string> = {
  WSH: 'WAS',
  JAC: 'JAX',
  LA: 'LAR',
};

export function findTeamByAbbr(abbr?: string | null): TeamInfo | undefined {
  if (!abbr) return undefined;
  const upper = abbr.toUpperCase();
  const normalized = ALIAS_MAP[upper] ?? upper;
  return TEAM_MAP.get(normalized);
}

export function normalizeTeamAbbr(abbr: string): string {
  const upper = abbr.toUpperCase();
  return ALIAS_MAP[upper] ?? upper;
}
