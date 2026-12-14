/** Typy wejścia reguł Lead Intelligence – lustro typów LINKARO (presence.ts, website-signals.ts). */
export type PresenceClass = 'website_facebook' | 'website_only' | 'facebook_only' | 'none';
export type WebsiteFinding = 'WEBSITE_FOUND' | 'WEBSITE_NOT_FOUND' | 'NO_WEBSITE_CONFIRMED' | 'WEBSITE_NOT_CHECKED';
export type { WebsiteSignals } from '../company360/audit-leads.js';
