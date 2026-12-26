import type { LifxLight, LifxSelectorOption } from './types.js';

const LIFX_BASE = 'https://api.lifx.com/v1';

export class LifxClient {
  private getToken: () => string;

  constructor(getToken: () => string) {
    this.getToken = getToken;
  }

  hasToken(): boolean {
    return this.getToken().trim().length > 0;
  }

  private encodeSelector(selector: string): string {
    return selector
      .split(',')
      .map((s) => encodeURIComponent(s.trim()))
      .filter(Boolean)
      .join(',');
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const token = this.getToken().trim();
    if (!token) {
      throw new Error('LIFX API token is not configured.');
    }

    const response = await fetch(`${LIFX_BASE}${endpoint}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(options.headers ?? {}),
      },
    });

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: string };
        if (body.error) detail = `${detail}: ${body.error}`;
      } catch {
        // Ignore JSON parse errors
      }
      throw new Error(`LIFX API error (${detail})`);
    }

    return (await response.json()) as T;
  }

  async listLights(selector = 'all'): Promise<LifxLight[]> {
    const encoded = this.encodeSelector(selector);
    return this.request<LifxLight[]>(`/lights/${encoded}`);
  }

  buildSelectorOptions(lights: LifxLight[]): LifxSelectorOption[] {
    const options: LifxSelectorOption[] = [
      {
        selector: 'all',
        label: `All Lights (${lights.length})`,
        type: 'all',
        count: lights.length,
      },
    ];

    const locations = new Map<string, { name: string; count: number }>();
    const groups = new Map<string, { name: string; count: number }>();

    for (const light of lights) {
      const loc = locations.get(light.location.id) ?? {
        name: light.location.name,
        count: 0,
      };
      loc.count += 1;
      locations.set(light.location.id, loc);

      const grp = groups.get(light.group.id) ?? {
        name: light.group.name,
        count: 0,
      };
      grp.count += 1;
      groups.set(light.group.id, grp);
    }

    for (const [id, info] of locations.entries()) {
      options.push({
        selector: `location_id:${id}`,
        label: `Location: ${info.name} (${info.count})`,
        type: 'location',
        count: info.count,
      });
    }

    for (const [id, info] of groups.entries()) {
      options.push({
        selector: `group_id:${id}`,
        label: `Group: ${info.name} (${info.count})`,
        type: 'group',
        count: info.count,
      });
    }

    for (const light of lights) {
      options.push({
        selector: `id:${light.id}`,
        label: `Light: ${light.label}${light.connected ? '' : ' (offline)'}`,
        type: 'light',
        connected: light.connected,
      });
    }

    return options;
  }

  async setState(
    selector: string,
    payload: {
      power?: 'on' | 'off';
      color?: string;
      brightness?: number;
      duration?: number;
    },
  ): Promise<unknown> {
    const encoded = this.encodeSelector(selector);
    return this.request(`/lights/${encoded}/state`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  async setStates(
    states: Array<{
      selector: string;
      power?: 'on' | 'off';
      color?: string;
      brightness?: number;
      duration?: number;
    }>,
  ): Promise<unknown> {
    return this.request('/lights/states', {
      method: 'PUT',
      body: JSON.stringify({ states }),
    });
  }

  async pulse(
    selector: string,
    payload: {
      color: string;
      from_color?: string;
      period?: number;
      cycles?: number;
      persist?: boolean;
      power_on?: boolean;
    },
  ): Promise<unknown> {
    const encoded = this.encodeSelector(selector);
    return this.request(`/lights/${encoded}/effects/pulse`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async breathe(
    selector: string,
    payload: {
      color: string;
      from_color?: string;
      period?: number;
      cycles?: number;
      persist?: boolean;
      power_on?: boolean;
      peak?: number;
    },
  ): Promise<unknown> {
    const encoded = this.encodeSelector(selector);
    return this.request(`/lights/${encoded}/effects/breathe`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async effectsOff(selector: string, powerOff = false): Promise<unknown> {
    const encoded = this.encodeSelector(selector);
    return this.request(`/lights/${encoded}/effects/off`, {
      method: 'POST',
      body: JSON.stringify({ power_off: powerOff }),
    });
  }
}
