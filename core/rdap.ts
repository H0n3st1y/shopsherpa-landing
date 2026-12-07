/**
 * Pure RDAP response parsing. The fetch lives in lib/domain-age.ts.
 * RDAP (RFC 9083) domain objects carry an `events` array; the registration
 * date is the event with eventAction "registration".
 */

import type { DomainAge } from './signals.js';

interface RdapEvent {
  eventAction?: unknown;
  eventDate?: unknown;
}

export function parseRdapRegistration(body: unknown): DomainAge | null {
  if (!body || typeof body !== 'object') return null;
  const events = (body as { events?: unknown }).events;
  if (!Array.isArray(events)) return null;

  for (const ev of events as RdapEvent[]) {
    if (ev?.eventAction !== 'registration' || typeof ev.eventDate !== 'string') continue;
    const t = Date.parse(ev.eventDate);
    if (Number.isNaN(t)) return null;
    return { createdAt: new Date(t).toISOString(), source: 'rdap' };
  }
  return null;
}
