import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Fetcher } from '../connectors/availability.ts';
import { haversineKm } from '../domain/matching.ts';
import type { ListingProperty, RegistrationRequest, WellKnown } from './types.ts';

export interface Listing {
  instanceId: string;
  instanceUrl: string;
  version: string;
  properties: ListingProperty[];
  firstSeenAt: string;
  lastSeenAt: string;
}

/** Stays per installation, so one installation cannot flood the guide. */
export const OPEN_MAX_PROPERTIES = 100;

/** Installations that stop checking in disappear from the guide. */
export const LISTING_TTL_MS = 3 * 86_400_000;

export class GuideError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const listingProperty = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  type: z.string().max(40),
  city: z.string().min(1).max(100),
  region: z.string().max(100).optional(),
  country: z.string().length(2),
  geo: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  summary: z.string().max(400),
  rooms: z.number().int().min(0).max(100_000).optional(),
});

export const registrationSchema = z.object({
  instanceId: z.string().regex(/^ins_[a-f0-9]{12}$/),
  instanceUrl: z.string().url().max(300),
  version: z.string().max(20),
  properties: z.array(listingProperty).max(500),
});

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * The INNLI guide: a small public index of self-hosted installations. It holds
 * no passports, prices or calendars — only enough to route an agent's question
 * to the right installations, which answer live.
 */
export class Guide {
  private listings: Listing[];
  private path?: string;
  private fetcher: Fetcher;
  private requireHttps: boolean;
  private key?: KeyObject;
  /** Public address of this guide, when configured; otherwise the address agents reach it at. */
  publicUrl?: string;

  /** Open to everyone and free: every installation that proves it runs at its address is listed, up to OPEN_MAX_PROPERTIES stays. */
  constructor(opts: { path?: string; fetcher: Fetcher; requireHttps: boolean; publicUrl?: string }) {
    this.publicUrl = opts.publicUrl?.replace(/\/$/, '');
    this.path = opts.path;
    this.fetcher = opts.fetcher;
    this.requireHttps = opts.requireHttps;
    this.listings = this.path && existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : [];
  }

  /**
   * The guide's own Ed25519 key. It signs every request the guide relays, so an
   * installation knows the request really comes from its guide and may trust
   * what the guide says about the agent behind it.
   */
  signingKey(): KeyObject {
    if (this.key) return this.key;
    const file = this.path ? `${this.path.replace(/\.json$/, '')}.signing-key.pem` : undefined;
    if (file && existsSync(file)) this.key = createPrivateKey(readFileSync(file, 'utf8'));
    else {
      this.key = generateKeyPairSync('ed25519').privateKey;
      if (file) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, this.key.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      }
    }
    return this.key;
  }

  private save(): void {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.listings, null, 2));
    renameSync(`${this.path}.tmp`, this.path);
  }

  active(now = Date.now()): Listing[] {
    return this.listings.filter((l) => now - Date.parse(l.lastSeenAt) < LISTING_TTL_MS);
  }

  get(instanceId: string): Listing | undefined {
    return this.active().find((l) => l.instanceId === instanceId);
  }

  private async fetchWellKnown(instanceUrl: string): Promise<WellKnown | null> {
    try {
      const res = await this.fetcher(`${instanceUrl}/.well-known/innli.json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8_000) });
      return res.ok ? ((await res.json()) as WellKnown) : null;
    } catch {
      return null;
    }
  }

  async register(raw: unknown): Promise<{ listed: number }> {
    const req: RegistrationRequest = registrationSchema.parse(raw);
    const instanceUrl = req.instanceUrl.replace(/\/$/, '');
    if (this.requireHttps && !instanceUrl.startsWith('https://')) throw new GuideError('Installatie moet bereikbaar zijn via https');

    // Proof that whoever registers actually runs this URL.
    const wk = await this.fetchWellKnown(instanceUrl);
    if (!wk || wk.instanceId !== req.instanceId) throw new GuideError('Installatie niet bereikbaar of instanceId komt niet overeen', 422);

    const properties = req.properties.slice(0, OPEN_MAX_PROPERTIES);
    const now = new Date().toISOString();
    const existing = this.listings.find((l) => l.instanceId === req.instanceId);
    const listing: Listing = {
      instanceId: req.instanceId,
      instanceUrl,
      version: req.version,
      properties,
      firstSeenAt: existing?.firstSeenAt ?? now,
      lastSeenAt: now,
    };
    this.listings = [...this.listings.filter((l) => l.instanceId !== req.instanceId && Date.now() - Date.parse(l.lastSeenAt) < LISTING_TTL_MS), listing];
    this.save();
    return { listed: properties.length };
  }

  /** Installations with at least one stay that could match the location filter. */
  candidates(filter: { area?: string; country?: string; near?: { lat: number; lng: number; radiusKm: number } }): Listing[] {
    return this.active().filter((l) =>
      l.properties.some((p) => {
        if (filter.country && norm(filter.country) !== norm(p.country)) return false;
        if (filter.area && !norm([p.city, p.region ?? '', p.name, p.summary].join(' ')).includes(norm(filter.area))) return false;
        if (filter.near && (!p.geo || haversineKm(filter.near, p.geo) > filter.near.radiusKm)) return false;
        return true;
      }),
    );
  }
}
