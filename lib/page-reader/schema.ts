/**
 * Output schema for the page reader. Sent to the API as a structured output
 * format, then checked again with zod before anything uses it.
 * Mirrors PageObservations in core/page-observations.ts.
 */

import { z } from 'zod';
import type { PageObservations } from '@/core/index.js';

const PAGE_TYPES = ['product', 'category', 'home', 'cart_or_checkout', 'other_store_page', 'not_a_store', 'blocked_or_empty'] as const;
const PAYMENT_METHODS = ['card', 'paypal', 'apple_pay', 'google_pay', 'shop_pay', 'buy_now_pay_later', 'bank_transfer', 'crypto', 'gift_card', 'p2p_app', 'cash_on_delivery', 'other'] as const;
const REVIEW_FLAGS = ['identical_text', 'all_five_star_no_detail', 'no_names_or_dates', 'wrong_product', 'imported_badge'] as const;

const str = { type: 'string' } as const;
const strList = { type: 'array', items: str } as const;
const nullableStr = { type: ['string', 'null'] } as const;

function obj(properties: Record<string, unknown>) {
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

export const PAGE_READER_SCHEMA: Record<string, unknown> = obj({
  page_type: { type: 'string', enum: PAGE_TYPES },
  checkout: obj({
    has_checkout_form: { type: 'boolean' },
    payment_link_domains: strList,
    payment_methods: { type: 'array', items: { type: 'string', enum: PAYMENT_METHODS } },
    payment_methods_quote: nullableStr,
  }),
  pricing: obj({
    distinct_price_count: { type: 'integer' },
    max_discount_percent: { type: ['integer', 'null'] },
    deep_discount_brands: strList,
  }),
  urgency_quotes: strList,
  reviews: obj({
    claimed_count: { type: ['integer', 'null'] },
    red_flags: { type: 'array', items: obj({ flag: { type: 'string', enum: REVIEW_FLAGS }, quote: str }) },
  }),
  identity: obj({
    business_name: nullableStr,
    contact_email: nullableStr,
    contact_phone: nullableStr,
    physical_address_found: { type: 'boolean' },
    return_policy_found: { type: 'boolean' },
    official_store_claim: { anyOf: [{ type: 'null' }, obj({ brand: str, quote: str })] },
  }),
  agent_manipulation: obj({ detected: { type: 'boolean' }, quotes: strList }),
  extraction_confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  extraction_note: str,
});

const Str = z.string().max(2000);

export const PageObservationsZ: z.ZodType<PageObservations> = z.object({
  page_type: z.enum(PAGE_TYPES),
  checkout: z.object({
    has_checkout_form: z.boolean(),
    payment_link_domains: z.array(Str).max(50),
    payment_methods: z.array(z.enum(PAYMENT_METHODS)).max(20),
    payment_methods_quote: Str.nullable(),
  }),
  pricing: z.object({
    distinct_price_count: z.number().int().min(0).max(100_000),
    max_discount_percent: z.number().int().nullable(),
    deep_discount_brands: z.array(Str).max(50),
  }),
  urgency_quotes: z.array(Str).max(20),
  reviews: z.object({
    claimed_count: z.number().int().nullable(),
    red_flags: z.array(z.object({ flag: z.enum(REVIEW_FLAGS), quote: Str })).max(20),
  }),
  identity: z.object({
    business_name: Str.nullable(),
    contact_email: Str.nullable(),
    contact_phone: Str.nullable(),
    physical_address_found: z.boolean(),
    return_policy_found: z.boolean(),
    official_store_claim: z.object({ brand: Str, quote: Str }).nullable(),
  }),
  agent_manipulation: z.object({ detected: z.boolean(), quotes: z.array(Str).max(20) }),
  extraction_confidence: z.enum(['high', 'medium', 'low']),
  extraction_note: Str,
});
