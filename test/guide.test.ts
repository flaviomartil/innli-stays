import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGuideApp } from '../src/directory/app.ts';
import { Guide } from '../src/directory/guide.ts';
import { ensureInstanceId, registerWithGuide } from '../src/directory/register.ts';
import { freeWindow, ownerKey, startTestServer, type TestServer } from './helpers.ts';

type Json = Record<string, any>;

async function startGuide(): Promise<{ url: string; server: Server }> {
  const guide = new Guide({ fetcher: fetch, requireHttps: false });
  const server = createServer(createGuideApp(guide));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

async function call(client: Client, name: string, args: Json): Promise<Json> {
  const res = (await client.callTool({ name, arguments: args })) as Json;
  if (res.isError) throw new Error(res.content[0].text);
  return res.structuredContent;
}

describe('INNLI guide for self-hosted installations', () => {
  let guide: { url: string; server: Server };
  let instance: TestServer;
  let client: Client;

  before(async () => {
    guide = await startGuide();
    instance = await startTestServer();
    client = new Client({ name: 'agent', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${guide.url}/mcp`), { requestInit: { headers: { 'x-agent-name': 'Reisagent X' } } }));
  });
  after(async () => {
    await client.close();
    await instance.close();
    await new Promise((r) => guide.server.close(r));
  });

  it('lists every stay of an installation, for free', async () => {
    const r = await registerWithGuide(instance.store, guide.url, instance.url);
    assert.equal(r.ok, true, r.message);
    const stays = await (await fetch(`${guide.url}/api/gids/stays`)).json();
    assert.equal(stays.length, 3);
    assert.match(stays[0].id, /^ins_[a-f0-9]{12}:prop_/);
  });

  it('answers agents live through the installation, with routable ids', async () => {
    const { checkin, checkout } = freeWindow(['hooiberg-tuinkamer'], 2);
    const search = await call(client, 'search_stays', { area: 'Veluwe', checkin, checkout, guests: { adults: 2, dogs: 1 }, requirements: ['enclosed_garden'] });
    assert.equal(search.installationsAsked, 1);
    const hooiberg = search.results.find((r: Json) => r.name === 'B&B De Hooiberg');
    assert.match(hooiberg.propertyId, /^ins_.*:prop_hooiberg$/);
    assert.match(hooiberg.offer.quoteId, /^ins_.*:q_/);

    const details = await call(client, 'get_stay_details', { propertyId: hooiberg.propertyId });
    assert.equal(details.name, 'B&B De Hooiberg');

    const booking = await call(client, 'prepare_booking', { quoteId: hooiberg.offer.quoteId });
    assert.ok(booking.url.startsWith(`${instance.url}/r/`), 'guest goes straight to the installation');

    const analytics = await (await fetch(`${instance.url}/api/owner/analytics`, { headers: { authorization: `Bearer ${ownerKey(instance, 'prop_hooiberg')}` } })).json();
    assert.ok(analytics.byAgent['Reisagent X via INNLI-gids'].requests >= 1);
  });

  it('rejects registrations for a URL the sender does not run', async () => {
    const res = await fetch(`${guide.url}/api/gids/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instanceId: 'ins_000000000000', instanceUrl: instance.url, version: '0', properties: [] }),
    });
    assert.equal(res.status, 422);
  });
});

describe('new agent tools through the guide', () => {
  it('routes compare_stays and request status across the guide', async () => {
    const guide = await startGuide();
    const instance = await startTestServer();
    const client = new Client({ name: 'agent', version: '1' });
    try {
      assert.equal((await registerWithGuide(instance.store, guide.url, instance.url)).ok, true);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${guide.url}/mcp`)));
      const id = ensureInstanceId(instance.store);
      const cmp = await call(client, 'compare_stays', { propertyIds: [`${id}:prop_hooiberg`, `${id}:prop_duinzicht`], guests: { adults: 2 } });
      assert.deepEqual(cmp.rows.map((r: Json) => r.propertyId).sort(), [`${id}:prop_duinzicht`, `${id}:prop_hooiberg`]);

      const { checkin, checkout } = freeWindow(['duinzicht-1'], 2);
      const quote = await call(client, 'get_quote', { propertyId: `${id}:prop_duinzicht`, unitId: 'kamer-1', checkin, checkout });
      const req = await call(client, 'request_booking', { quoteId: quote.quoteId, guest: { name: 'Via Gids', email: 'gids@example.com' }, guestConsent: true });
      assert.match(req.statusToken, new RegExp(`^${id}:`));
      assert.equal((await call(client, 'check_status', { statusToken: req.statusToken })).status, 'new');
    } finally {
      await client.close();
      await instance.close();
      await new Promise((r) => guide.server.close(r));
    }
  });
});

describe('INNLI guide: no limits to pay for', () => {
  it('lists a 48-room hotel next to a small B&B', async () => {
    const guide = await startGuide();
    const instance = await startTestServer({ hotel: true });
    try {
      assert.equal((await registerWithGuide(instance.store, guide.url, instance.url)).ok, true);
      const stays = await (await fetch(`${guide.url}/api/gids/stays`)).json();
      for (const name of ['Hotel Het Spaarne', 'B&B De Hooiberg']) assert.ok(stays.some((s: Json) => s.name === name), name);
    } finally {
      await instance.close();
      await new Promise((r) => guide.server.close(r));
    }
  });
});
