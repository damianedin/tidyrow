/**
 * Control Center: przełączniki żyją w LINKARO (tam zapada decyzja o wysyłce). Company 360 tylko je czyta i zmienia.
 * Stan nieznany (LINKARO nie odpowiada) = automatyka traktowana jak wstrzymana, wysyłka jak zatrzymana.
 */
export interface ControlState {
  automation: boolean;
  auto_send: boolean;
  outreach: boolean;
  social_posting: boolean;
  queue: { ready: number; waiting: number };
  business_hours: { open: boolean; next: string | null };
  blockers: { outreach: Array<{ code: string; label: string }>; auto_send: Array<{ code: string; label: string }> };
  history: Array<{ switch: string; from: boolean; to: boolean; by: string; changed_at: string }>;
}
export type ControlSwitch = 'automation' | 'auto_send' | 'outreach' | 'social_posting';

export function linkaroControl(config: { baseUrl: string; user: string; password: string }, fetchImpl: typeof fetch = fetch) {
  const headers = { authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`, accept: 'application/json' };
  const url = new URL('/api/control', config.baseUrl);
  return {
    async state(): Promise<ControlState> {
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`LINKARO control HTTP ${response.status}`);
      return (await response.json()) as ControlState;
    },
    async set(name: ControlSwitch, enabled: boolean, by: string): Promise<{ status: number; body: unknown }> {
      const response = await fetchImpl(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ name, enabled, by, confirm: true }), signal: AbortSignal.timeout(15_000) });
      return { status: response.status, body: await response.json().catch(() => ({})) };
    },
    async complianceRecord(): Promise<Record<string, string> | null> {
      const response = await fetchImpl(new URL('/api/control/compliance', config.baseUrl), { headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`LINKARO compliance HTTP ${response.status}`);
      return ((await response.json()) as { record: Record<string, string> | null }).record;
    },
    /** Zapis (albo wycofanie: null) udokumentowanego przeglądu polityki w LINKARO. */
    async compliance(record: { reviewer: string; reviewed_at: string; policy_ref: string; linkaro: boolean } | null): Promise<{ status: number }> {
      const response = await fetchImpl(new URL('/api/control/compliance', config.baseUrl), { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ record, confirm: true }), signal: AbortSignal.timeout(15_000) });
      return { status: response.status };
    },
  };
}
export type LinkaroControl = ReturnType<typeof linkaroControl>;

/** Automat (handoff) działa tylko, gdy stan jest znany i włączony. */
export const mayAutomate = async (control: Pick<LinkaroControl, 'state'>): Promise<boolean> => control.state().then((state) => state.automation === true, () => false);
