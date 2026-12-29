import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import { AgentError, errorBody } from '../agentErrors.ts';
import type { Catalog } from '../catalog.ts';
import { DateRangeError } from '../domain/dates.ts';
import { ASSISTANT_ACCESS, type AssistantAccess, type HostAssistant, type Property } from '../domain/types.ts';
import { withDatePrices } from '../domain/rates.ts';
import { bearer, hashKey, newKey, safeEqual, type OwnerRequest } from '../http/auth.ts';
import { rateWindow } from '../http/safeFetch.ts';
import { turnoversToken } from '../connectors/export.ts';
import type { QuestionService } from '../requests/questions.ts';
import type { ReviewService } from '../requests/reviews.ts';
import type { RequestService } from '../requests/service.ts';
import type { WishService } from '../requests/wishes.ts';
import type { Store } from '../store.ts';
import { adviceFor } from './advice.ts';
import { HostChanges } from './changes.ts';
import { createHostMcpServer, hostOpenApi } from './server.ts';
import { changeView, HOST_TOOLS, runHostTool, type HostToolContext, type HostToolName } from './tools.ts';
import { turnovers, turnoversIcs } from './turnovers.ts';

export const HOST_MCP_PATH = '/host/mcp';
export const HOST_API_PATH = '/api/host/v1';
const MAX_ASSISTANTS = 20;
const STATUS_OF: Record<string, number> = { NOT_FOUND: 404, CONFLICT: 409, UNAVAILABLE: 409, FORBIDDEN: 403, LIMIT_REACHED: 429, RATE_LIMITED: 429, UPSTREAM_ERROR: 502 };

export interface HostDeps {
  store: Store;
  catalog: Catalog;
  requests: RequestService;
  questions: QuestionService;
  reviews: ReviewService;
  wishes: WishService;
  publicUrl: string;
}

/** Makes a key for an assistant of the owner. The key is returned once; only its hash is kept. */
export function addAssistant(store: Store, property: Property, input: { name: string; access: AssistantAccess; days?: number }): { assistant: HostAssistant; key: string } {
  const now = new Date();
  // Expired keys make room for new ones.
  const live = (property.assistants ?? []).filter((a) => !a.expiresAt || a.expiresAt > now.toISOString());
  if (live.length >= MAX_ASSISTANTS) throw new AgentError(`At most ${MAX_ASSISTANTS} assistants.`, { code: 'LIMIT_REACHED', hint: 'Withdraw one first.', nextTools: [] });
  const key = newKey('innli_ast');
  const assistant: HostAssistant = { id: `ast_${randomUUID().slice(0, 8)}`, name: input.name, access: input.access, keyHash: hashKey(key), createdAt: now.toISOString(), expiresAt: input.days ? new Date(now.getTime() + input.days * 86_400_000).toISOString() : undefined };
  property.assistants = [...live, assistant];
  store.saveProperty(property);
  return { assistant, key };
}

const view = ({ keyHash: _k, ...a }: HostAssistant) => a;

/** What the owner's own AI agents use: /host/mcp and the same tools over REST. */
export function hostAgentRouter(deps: HostDeps, changes: HostChanges): Router {
  const { store } = deps;
  const base = deps.publicUrl.replace(/\/$/, '');
  const r = express.Router();
  const limit = rateWindow(120);
  const wrongKeys = rateWindow(30);

  const identify = (req: Request, res: Response): HostToolContext | null => {
    const key = bearer(req);
    const found = key ? store.findAssistantByKeyHash(hashKey(key)) : undefined;
    const expired = found?.assistant.expiresAt && found.assistant.expiresAt <= new Date().toISOString();
    const rate = found ? limit(found.assistant.id) : wrongKeys(req.ip ?? 'unknown');
    if (!rate.allowed) {
      res.status(429).set('retry-after', String(rate.resetSeconds)).json({ error: 'Too many requests', ...errorBody('Too many requests', { code: 'RATE_LIMITED', retryAfterSeconds: rate.resetSeconds }) });
      return null;
    }
    if (!found || expired) {
      // The owner key is refused on purpose: it opens everything and does not belong in an AI app.
      const ownerKey = key && (store.findPropertyByOwnerKeyHash(hashKey(key)) || store.findStaffByKeyHash(hashKey(key)));
      const message = ownerKey ? 'Do not give your own key to an AI agent. Make an assistant key in the dashboard, under "AI assistants".' : expired ? 'This key has expired.' : 'Assistant key required. The owner makes one in the dashboard, under "AI assistants", or connects through OAuth.';
      res.status(401).set('www-authenticate', `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource${HOST_MCP_PATH}"${key ? ', error="invalid_token"' : ''}`).json({ error: message });
      return null;
    }
    const { property, assistant } = found;
    const today = new Date().toISOString().slice(0, 10);
    if (assistant.lastSeenAt?.slice(0, 10) !== today) {
      assistant.lastSeenAt = new Date().toISOString();
      store.saveProperty(property);
    }
    return { store, catalog: deps.catalog, requests: deps.requests, wishes: deps.wishes, changes, property, assistant, publicUrl: base };
  };

  r.post(HOST_MCP_PATH, async (req, res) => {
    const ctx = identify(req, res);
    if (!ctx) return;
    const server = createHostMcpServer(ctx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  r.all(HOST_MCP_PATH, (_req, res) => {
    res.status(405).set('allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  });

  r.get(`${HOST_API_PATH}/openapi.json`, (_req, res) => {
    res.json(hostOpenApi(base));
  });
  r.post(`${HOST_API_PATH}/tools/:name`, async (req, res) => {
    const ctx = identify(req, res);
    if (!ctx) return;
    const name = String(req.params.name);
    const fail = (message: string, details: ConstructorParameters<typeof AgentError>[1]) => {
      const e = errorBody(message, details);
      res.status(STATUS_OF[e.code] ?? 400).json({ ...e, error: message });
    };
    if (!Object.hasOwn(HOST_TOOLS, name)) return fail(`Unknown tool: ${name}`, { code: 'NOT_FOUND', hint: `See ${HOST_API_PATH}/openapi.json for the tools.`, nextTools: [] });
    const parsed = z.object(HOST_TOOLS[name as HostToolName].inputSchema as z.ZodRawShape).safeParse(req.body ?? {});
    if (!parsed.success) return fail(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '), { code: 'INVALID_INPUT', nextTools: [] });
    try {
      res.json(await runHostTool(ctx, name as HostToolName, parsed.data));
    } catch (err) {
      if (err instanceof AgentError) fail(err.message, err);
      else if (err instanceof DateRangeError) fail(err.message, { code: 'INVALID_INPUT', nextTools: [] });
      else throw err;
    }
  });

  /** Cleaning calendar without guest names; the link is secret and can be shared with whoever cleans. */
  r.get('/api/public/turnovers/:file', async (req, res) => {
    const p = store.getProperty(String(req.params.file).replace(/\.ics$/, ''));
    if (!p || typeof req.query.key !== 'string' || !safeEqual(req.query.key, turnoversToken(p))) {
      res.status(404).end();
      return;
    }
    const list = await turnovers(store, deps.catalog, p, 60);
    res.type('text/calendar').set('cache-control', 'no-store').set('x-robots-tag', 'noindex').send(turnoversIcs(p, list.turnovers));
  });
  return r;
}

/** The same subjects for people, in the dashboard: assistants, approving changes, price advice, cleaning. Mounted behind the owner login. */
export function hostOwnerRouter(deps: HostDeps, changes: HostChanges): Router {
  const { store, catalog } = deps;
  const base = deps.publicUrl.replace(/\/$/, '');
  const r = express.Router();
  const property = (req: Request) => (req as OwnerRequest).property;
  const who = (req: Request) => ((req as OwnerRequest).role === 'owner' ? ('owner' as const) : ('staff' as const));
  const guarded = (run: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
    try {
      await run(req, res);
    } catch (err) {
      if (!(err instanceof AgentError)) throw err;
      res.status(STATUS_OF[err.code] ?? 400).json({ ...err.toJSON(), error: err.message });
    }
  };

  r.get('/assistants', (req, res) => {
    res.json({ assistants: (property(req).assistants ?? []).map(view), mcpUrl: `${base}${HOST_MCP_PATH}`, openApiUrl: `${base}${HOST_API_PATH}/openapi.json` });
  });
  r.post('/assistants', guarded((req, res) => {
    const input = z.object({ name: z.string().trim().min(2).max(80), access: z.enum(ASSISTANT_ACCESS).default('propose') }).parse(req.body);
    const { assistant, key } = addAssistant(store, property(req), input);
    res.status(201).json({ assistant: view(assistant), key });
  }));
  r.delete('/assistants/:id', (req, res) => {
    const p = property(req);
    const left = (p.assistants ?? []).filter((a) => a.id !== req.params.id);
    if (left.length === (p.assistants?.length ?? 0)) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    p.assistants = left;
    // What it still had waiting goes with it.
    for (const c of changes.list(p)) if (c.by.id === req.params.id && (c.status === 'waiting_for_owner' || c.status === 'needs_confirmation')) changes.reject(p, c.id, 'owner');
    store.saveProperty(p);
    res.json({ ok: true });
  });

  r.get('/changes', (req, res) => {
    res.json({ changes: changes.list(property(req)).map(changeView) });
  });
  r.post('/changes/:id/approve', guarded(async (req, res) => {
    res.json({ change: changeView(await changes.approve(property(req), String(req.params.id), who(req))) });
  }));
  r.post('/changes/:id/reject', guarded((req, res) => {
    res.json({ change: changeView(changes.reject(property(req), String(req.params.id), who(req))) });
  }));
  r.post('/changes/:id/undo', guarded((req, res) => {
    const u = changes.undo(property(req), String(req.params.id));
    res.json({ change: changeView(u.change), restored: u.restored, leftAlone: u.leftAlone });
  }));

  r.get('/price-advice', async (req, res) => {
    res.json(await adviceFor(store, catalog, property(req), { days: Number(req.query.days) || 90 }));
  });
  /** Price and minimum stay for single dates; null clears. */
  r.put('/units/:unitId/dates', (req, res) => {
    const p = property(req);
    const unit = p.units.find((u) => u.id === req.params.unitId);
    if (!unit) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    const { dates } = z
      .object({ dates: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.object({ ratePerNight: z.number().min(0).max(10_000).optional(), minNights: z.number().int().min(1).max(30).optional() }).nullable()).refine((d) => Object.keys(d).length <= 400) })
      .parse(req.body);
    unit.rates = withDatePrices(unit, dates);
    store.saveProperty(p);
    res.json({ unitId: unit.id, dates: unit.rates.dates ?? {} });
  });

  r.get('/turnovers', async (req, res) => {
    const p = property(req);
    const days = Math.min(60, Math.max(1, Number(req.query.days) || 14));
    res.json({ ...(await turnovers(store, catalog, p, days)), feedUrl: `${base}/api/public/turnovers/${encodeURIComponent(p.id)}.ics?key=${turnoversToken(p)}` });
  });
  return r;
}
