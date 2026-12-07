import { describe, expect, it } from 'vitest';
import { parseRdapRegistration, verify } from './index.js';

const NOW = new Date('2026-12-07T00:00:00Z');
const age = (iso: string) => ({ createdAt: iso, source: 'rdap' });

describe('domain age', () => {
  it('a 5-day-old domain is medium danger and alone gives caution', () => {
    const r = verify({ url: 'https://cheap-sneakers-outlet.com/', domainAge: age('2026-12-02T00:00:00Z'), now: NOW });
    const item = r.evidence.find(e => e.id === 'young_domain');
    expect(item?.tier).toBe('medium');
    expect(r.domainAgeDays).toBe(5);
    expect(r.verdict).toBe('caution');
  });

  it('a new domain plus a second medium signal reaches danger', () => {
    const r = verify({
      url: 'https://cheap-sneakers-outlet.com/',
      domainAge: age('2026-12-02T00:00:00Z'),
      pageHints: { reviewWidgetCount: 4, hasCheckoutForm: true },
      now: NOW,
    });
    expect(r.verdict).toBe('danger');
    expect(r.rule).toBe('medium_consensus');
  });

  it('a 3-month-old domain is weak danger', () => {
    const r = verify({ url: 'https://cheap-sneakers-outlet.com/', domainAge: age('2026-09-01T00:00:00Z'), now: NOW });
    expect(r.evidence.find(e => e.id === 'young_domain')?.tier).toBe('weak');
    expect(r.verdict).toBe('caution');
  });

  it('an old domain adds nothing and does not make a store trusted', () => {
    const r = verify({ url: 'https://some-old-store.com/', domainAge: age('2009-01-01T00:00:00Z'), now: NOW });
    expect(r.evidence.some(e => e.id === 'young_domain')).toBe(false);
    expect(r.verdict).toBe('unverified');
  });

  it('unknown or garbage age adds nothing', () => {
    expect(verify({ url: 'https://x-store.com/', domainAge: null, now: NOW }).evidence).toHaveLength(0);
    expect(verify({ url: 'https://x-store.com/', domainAge: age('not a date'), now: NOW }).evidence).toHaveLength(0);
    expect(verify({ url: 'https://x-store.com/', domainAge: age('2027-06-01T00:00:00Z'), now: NOW }).evidence).toHaveLength(0);
  });

  it('registry merchants are never flagged by age', () => {
    const r = verify({ url: 'https://amazon.com/', domainAge: age('2026-12-01T00:00:00Z'), now: NOW });
    expect(r.verdict).toBe('trusted');
  });
});

describe('parseRdapRegistration()', () => {
  it('reads the registration event', () => {
    const body = { events: [
      { eventAction: 'expiration', eventDate: '2027-08-13T04:00:00Z' },
      { eventAction: 'registration', eventDate: '1995-08-14T04:00:00Z' },
    ] };
    expect(parseRdapRegistration(body)).toEqual({ createdAt: '1995-08-14T04:00:00.000Z', source: 'rdap' });
  });

  it('returns null for missing or malformed data', () => {
    expect(parseRdapRegistration(null)).toBeNull();
    expect(parseRdapRegistration({})).toBeNull();
    expect(parseRdapRegistration({ events: 'x' })).toBeNull();
    expect(parseRdapRegistration({ events: [{ eventAction: 'registration', eventDate: 'soon' }] })).toBeNull();
  });
});
