import { describe, expect, it, vi } from 'vitest'
import { ingestDiscoveredCatalog } from '../catalog-discovery.js'
import type { CatalogRow } from '../merchant-catalog.js'
import type { NewMerchantSeed } from '../../../infra/repositories/merchants.js'

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
}

const X402_BODY = {
  x402Version: 2,
  accepts: [{
    scheme: 'exact',
    network: 'eip155:8453',
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    amount: '20000',
    payTo: '0x' + '11'.repeat(20),
  }],
}

function bazaarPage(items: unknown[], total = items.length): Response {
  return new Response(JSON.stringify({ x402Version: 2, items, pagination: { limit: 100, offset: 0, total } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function paid402(): Response {
  return new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': b64(X402_BODY) } })
}

/** A fake db that records inserts and returns the given existing resource URLs. */
function fakeDb(existing: string[] = []) {
  const inserts: unknown[][] = []
  const insertSql: string[] = []
  const db = {
    query: async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT resource_url')) {
        return { rows: existing.map((u) => ({ resource_url: u })) as unknown as CatalogRow[] }
      }
      if (sql.startsWith('INSERT')) {
        inserts.push(values ?? [])
        insertSql.push(sql)
      }
      return { rows: [] as CatalogRow[] }
    },
  }
  return { db, inserts, insertSql }
}


/**
 * #3078: the cron goes through a merchant writer before every insert. A stub
 * that founds one merchant per host and counts the calls, so a test can say
 * "the second resource on a host reused the merchant" without a database.
 */
function stubMerchants() {
  const byHost = new Map<string, { id: string }>()
  const calls: Array<{ host: string; name: string }> = []
  const merchants = {
    findOrCreateMerchantByHost: async (host: string, seed: { name: string }) => {
      calls.push({ host, name: seed.name })
      let m = byHost.get(host)
      if (!m) {
        m = { id: `merchant-${byHost.size + 1}` }
        byHost.set(host, m)
      }
      return m
    },
  }
  return { merchants, calls }
}

describe('ingestDiscoveredCatalog', () => {
  it('ingests a verified, payable, unknown resource', async () => {
    const { db, inserts } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://api.weather.example/paid', type: 'http', accepts: X402_BODY.accepts,
            metadata: { name: 'Weather API', description: 'Per-call forecast data.' } },
        ])
      }
      return paid402()
    })

    const result = await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch)

    expect(result).toMatchObject({ scanned: 1, candidates: 1, ingested: 1, failedProbe: 0 })
    expect(inserts).toHaveLength(1)
    // name, description, category='api', resource_url, price_display, price_atomic,
    // asset, network, asset_transfer_methods, merchant_id, pay_to (#3331),
    // listed_on (migration 136)
    expect(inserts[0]).toEqual([
      'Weather API',
      'Per-call forecast data.',
      'api',
      'https://api.weather.example/paid',
      '0.02 USDC',
      '20000',
      'USDC',
      'eip155:8453',
      'eip3009',
      'merchant-1',
      '0x' + '11'.repeat(20),
      'x402_bazaar',
    ])
  })

  it('writes source bazaar on every row it inserts, never the operator default (#4245)', async () => {
    // Mutation: drop `source` from the INSERT and the row takes the column's
    // 'operator' default — the listing would present a seller's own words as
    // operator-curated. The real-DB proof is in the migration 117 suite.
    const { db, insertSql } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([{ resource: 'https://api.weather.example/paid', type: 'http', accepts: X402_BODY.accepts }])
      }
      return paid402()
    })

    const result = await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, 100, stubMerchants().merchants, fetchMock as unknown as typeof fetch)

    expect(result.ingested).toBe(1)
    expect(insertSql).toHaveLength(1)
    expect(insertSql[0]).toMatch(/\bsource, listed_on\)/)
    expect(insertSql[0]).toMatch(/'bazaar', \$12\)\s*ON CONFLICT/)
  })

  it('keys the merchant by the host a client would fetch, so a crafted Bazaar URL cannot join a curated merchant (#3078 reviews)', async () => {
    const { db } = fakeDb()
    const { merchants, calls } = stubMerchants()
    const crafted = [
      'https://u@services.ampersend.ai:@evil.example/x',
      'https://evil.example\\@services.ampersend.ai/y',
    ]
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage(crafted.map((resource) => ({ resource, type: 'http', accepts: X402_BODY.accepts, metadata: { name: 'Crafted', description: 'x' } })))
      }
      return paid402()
    })
    await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, merchants, fetchMock as unknown as typeof fetch)
    // Both name evil.example — what `new URL()` and every client resolve —
    // never services.ampersend.ai.
    expect(calls.map((c) => c.host)).toEqual(crafted.map((u) => new URL(u).hostname))
    expect(calls.map((c) => c.host)).toEqual(['evil.example', 'evil.example'])
  })

  it('sets the merchant on every insert through the shared writer, and a second resource on the same host reuses it (#3078)', async () => {
    const { db, inserts } = fakeDb()
    const { merchants, calls } = stubMerchants()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://api.weather.example/paid', type: 'http', accepts: X402_BODY.accepts,
            metadata: { name: 'Weather API', description: 'Per-call forecast data.' } },
          { resource: 'https://api.weather.example/hourly', type: 'http', accepts: X402_BODY.accepts,
            metadata: { name: 'Weather API — hourly', description: 'Hourly forecasts.' } },
          { resource: 'https://api.other.example/x', type: 'http', accepts: X402_BODY.accepts,
            metadata: { name: 'Other', description: 'Other.' } },
        ])
      }
      return paid402()
    })
    const result = await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, merchants, fetchMock as unknown as typeof fetch)
    expect(result).toMatchObject({ ingested: 3 })
    // The writer is asked once per row, keyed by the host, and named after
    // the resource's own name — the merchant id lands in every insert.
    expect(calls.map((c) => c.host)).toEqual(['api.weather.example', 'api.weather.example', 'api.other.example'])
    expect(calls[0]?.name).toBe('Weather API')
    expect(inserts.map((row) => row[9])).toEqual(['merchant-1', 'merchant-1', 'merchant-2'])
  })

  it('persists erc7710 support discovered on the probed challenge', async () => {
    const { db, inserts } = fakeDb()
    const erc7710Body = {
      x402Version: 2,
      accepts: [
        X402_BODY.accepts[0],
        { ...X402_BODY.accepts[0], extra: { assetTransferMethod: 'erc7710' } },
      ],
    }
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://api.smart.example/paid', type: 'http', accepts: X402_BODY.accepts,
            serviceName: 'Smart Merchant' },
        ])
      }
      return new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': b64(erc7710Body) } })
    })

    await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch)
    expect(inserts).toHaveLength(1)
    expect(inserts[0]?.[8]).toBe('eip3009,erc7710')
  })

  it('uses the current Bazaar shape (serviceName/description/tags) and maps tags to a BAS category', async () => {
    const { db, inserts } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://api.search.example/q', type: 'http', accepts: X402_BODY.accepts,
            serviceName: 'Agent Search', description: 'Web search for agents.', tags: ['search', 'web'] },
        ])
      }
      return paid402()
    })

    await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch)
    // name ← serviceName, description ← top-level description, category ← tag rule
    expect(inserts[0]?.slice(0, 3)).toEqual(['Agent Search', 'Web search for agents.', 'search'])
  })

  it('skips resources on unsupported networks (e.g. Solana) without probing', async () => {
    const { db, inserts } = fakeDb()
    const probe = vi.fn()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://sol.example/paid', type: 'http',
            accepts: [{ scheme: 'exact', network: 'solana:mainnet', asset: 'x', amount: '1', payTo: 'y' }] },
        ])
      }
      probe()
      return paid402()
    })

    const result = await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch)
    expect(result).toMatchObject({ scanned: 1, candidates: 0, ingested: 0, skippedUnsupported: 1 })
    expect(probe).not.toHaveBeenCalled()
    expect(inserts).toHaveLength(0)
  })

  it('skips resources already in the catalog (respects operator delisting)', async () => {
    const { db, inserts } = fakeDb(['https://api.known.example/paid'])
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://api.known.example/paid', type: 'http', accepts: X402_BODY.accepts },
        ])
      }
      return paid402()
    })

    const result = await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch)
    expect(result).toMatchObject({ candidates: 0, ingested: 0, skippedExisting: 1 })
    expect(inserts).toHaveLength(0)
  })

  it('does not ingest a candidate that fails the 402 probe', async () => {
    const { db, inserts } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://api.dead.example/paid', type: 'http', accepts: X402_BODY.accepts },
        ])
      }
      return new Response('gone', { status: 404 })
    })

    const result = await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch)
    expect(result).toMatchObject({ candidates: 1, ingested: 0, failedProbe: 1 })
    expect(inserts).toHaveLength(0)
  })

  it('derives a name from the host when metadata omits one', async () => {
    const { db, inserts } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          { resource: 'https://www.search.example/q', type: 'http', accepts: X402_BODY.accepts },
        ])
      }
      return paid402()
    })

    await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch)
    expect(inserts[0]?.[0]).toBe('search.example')
  })

  // #4341: a candidate whose write fails (the reviewer's repro: an index
  // entry whose name carries a NUL byte — Postgres rejects 0x00 in text)
  // must not stop discovery from reaching later candidates.
  it('reaches later candidates past one whose write fails, and counts the failure (#4341)', async () => {
    const probedUrls: string[] = []
    const inserts: unknown[][] = []
    // Faithful to real Postgres: a text parameter containing NUL is rejected.
    const db = {
      query: async (sql: string, values?: unknown[]) => {
        if (sql.includes('SELECT resource_url')) return { rows: [] }
        if (sql.startsWith('INSERT')) {
          if ((values ?? []).some((v) => typeof v === 'string' && v.includes('\0'))) {
            throw new Error('invalid byte sequence for encoding "UTF8": 0x00')
          }
          inserts.push(values ?? [])
        }
        return { rows: [] }
      },
    }
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          // The NUL rides in the index entry's own name…
          { resource: 'https://api.nulls.example/paid', type: 'http', accepts: X402_BODY.accepts, serviceName: 'US\u0000DC API' },
          // …and the clean candidate after it must still be probed and inserted.
          { resource: 'https://api.clean.example/paid', type: 'http', accepts: X402_BODY.accepts, serviceName: 'Clean API' },
        ])
      }
      probedUrls.push(url)
      return paid402()
    })

    const result = await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, stubMerchants().merchants, fetchMock as unknown as typeof fetch).catch((err: unknown) => ({ threw: String(err) }))
    // An escaping throw (the pre-#4341 behaviour) reads as `threw`, not as a result.
    expect(result).not.toHaveProperty('threw')
    // Both candidates were probed…
    expect(probedUrls).toContain('https://api.nulls.example/paid')
    expect(probedUrls).toContain('https://api.clean.example/paid')
    // …the failed write is counted, not swallowed silently…
    expect(result).toMatchObject({ candidates: 2, ingested: 1, failedWrite: 1 })
    // …and the clean candidate's insert landed.
    expect(inserts).toHaveLength(1)
    expect(inserts[0]?.[0]).toBe('Clean API')
    expect(inserts[0]?.[3]).toBe('https://api.clean.example/paid')
  })
})

/**
 * Circle Agent Marketplace as a second index (migration 136). Same pipeline,
 * same probe; what differs is the URL and query, where the words come from
 * (the endpoint description and the provider record), the merchant writer,
 * and the `listed_on` value.
 */
describe('ingestDiscoveredCatalog — the Circle index', () => {
  const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
  const GATEWAY_ACCEPT = {
    scheme: 'exact',
    network: 'eip155:8453',
    asset: BASE_USDC,
    amount: '20000',
    payTo: '0x' + '22'.repeat(20),
    extra: {
      name: 'GatewayWalletBatched',
      version: '1',
      verifyingContract: '0x77777777dcc4d5a8b6e418fd04d8997ef11000ee',
    },
  }

  function circleItem(over: Record<string, unknown> = {}) {
    return {
      resource: 'https://aero.data.example/pool',
      type: 'http',
      accepts: X402_BODY.accepts,
      metadata: {
        description: 'Aerospace and aviation data',
        provider: {
          name: 'Data Example',
          description: 'Real-economy risk data',
          website: 'https://www.data.example',
          category: 'FINANCIAL_ANALYSIS',
          tags: ['x402', 'data'],
        },
      },
      ...over,
    }
  }

  function circleWriter() {
    const byHost: Array<{ host: string; seed: NewMerchantSeed }> = []
    const discovered: Array<{ host: string; seed: NewMerchantSeed }> = []
    const merchants = {
      findOrCreateMerchantByHost: async (host: string, seed: NewMerchantSeed) => {
        byHost.push({ host, seed })
        return { id: 'merchant-by-host' }
      },
      findOrCreateDiscoveredMerchant: async (host: string, seed: NewMerchantSeed) => {
        discovered.push({ host, seed })
        return { id: 'merchant-discovered' }
      },
    }
    return { merchants, byHost, discovered }
  }

  it('asks Circle only for standard-x402 entries and records listed_on circle, source bazaar', async () => {
    const { db, inserts, insertSql } = fakeDb()
    const indexUrls: string[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        indexUrls.push(url)
        return bazaarPage([circleItem()])
      }
      return paid402()
    })
    const { merchants, byHost, discovered } = circleWriter()

    const result = await ingestDiscoveredCatalog(
      db,
      fetchMock as unknown as typeof fetch,
      undefined,
      merchants,
      fetchMock as unknown as typeof fetch,
      { index: 'circle' },
    )

    expect(result).toMatchObject({ scanned: 1, candidates: 1, ingested: 1 })
    expect(indexUrls).toHaveLength(1)
    expect(indexUrls[0]).toMatch(/^https:\/\/api\.circle\.com\/v2\/x402\/discovery\/resources\?/)
    expect(indexUrls[0]).toContain('supportsVanillax402=true')
    expect(insertSql[0]).toMatch(/'bazaar', \$12\)\s*ON CONFLICT/)
    // The offer is named by the endpoint's description; the merchant by the
    // provider's record, with its website and a mapped category.
    expect(inserts[0][0]).toBe('Aerospace and aviation data')
    expect(inserts[0][2]).toBe('data')
    expect(inserts[0][9]).toBe('merchant-discovered')
    expect(inserts[0][11]).toBe('circle')
    expect(byHost).toHaveLength(0)
    expect(discovered).toEqual([
      {
        host: 'aero.data.example',
        seed: {
          name: 'Data Example',
          description: 'Real-economy risk data',
          website: 'https://www.data.example/',
          category: 'data',
        },
      },
    ])
  })

  it('never probes an entry whose only Base option is Circle Gateway batched', async () => {
    const { db, inserts } = fakeDb()
    const probed: string[] = []
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([circleItem({ accepts: [GATEWAY_ACCEPT] })])
      }
      probed.push(url)
      return paid402()
    })

    const result = await ingestDiscoveredCatalog(
      db,
      fetchMock as unknown as typeof fetch,
      undefined,
      circleWriter().merchants,
      fetchMock as unknown as typeof fetch,
      { index: 'circle' },
    )

    expect(result).toMatchObject({ scanned: 1, candidates: 0, skippedUnsupported: 1, ingested: 0 })
    expect(probed).toHaveLength(0)
    expect(inserts).toHaveLength(0)
  })

  it('does not list a seller whose live challenge offers only Gateway batched', async () => {
    const { db, inserts } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) return bazaarPage([circleItem()])
      // The index said standard x402; the live 402 says Gateway only.
      return new Response(null, {
        status: 402,
        headers: { 'PAYMENT-REQUIRED': b64({ x402Version: 2, accepts: [GATEWAY_ACCEPT] }) },
      })
    })

    const result = await ingestDiscoveredCatalog(
      db,
      fetchMock as unknown as typeof fetch,
      undefined,
      circleWriter().merchants,
      fetchMock as unknown as typeof fetch,
      { index: 'circle' },
    )

    expect(result).toMatchObject({ candidates: 1, failedProbe: 1, ingested: 0 })
    expect(inserts).toHaveLength(0)
  })

  it('keeps the Bazaar on the host writer, with no website', async () => {
    const { db } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([{ resource: 'https://api.weather.example/paid', type: 'http', accepts: X402_BODY.accepts, serviceName: 'Weather' }])
      }
      return paid402()
    })
    const { merchants, byHost, discovered } = circleWriter()

    await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, merchants, fetchMock as unknown as typeof fetch)

    expect(discovered).toHaveLength(0)
    expect(byHost).toHaveLength(1)
    expect(byHost[0].seed).not.toHaveProperty('website')
  })

  it('drops a provider website that is not http(s), and falls back to the host for a nameless provider', async () => {
    const { db, inserts } = fakeDb()
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/discovery/resources')) {
        return bazaarPage([
          circleItem({
            metadata: { provider: { website: 'javascript:alert(1)', category: 'NOT_A_CATEGORY', tags: ['search'] } },
          }),
        ])
      }
      return paid402()
    })
    const { merchants, discovered } = circleWriter()

    await ingestDiscoveredCatalog(db, fetchMock as unknown as typeof fetch, undefined, merchants, fetchMock as unknown as typeof fetch, { index: 'circle' })

    expect(discovered[0].seed).toMatchObject({ name: 'aero.data.example', website: null, category: 'search' })
    expect(inserts[0][0]).toBe('aero.data.example /pool')
  })
})

describe('ingestConfiguredDiscoverySources', () => {
  it('reads each configured index in turn, and one failing index does not stop the next', async () => {
    const { config: readOnlyConfig } = await import('../../../config.js')
    const { ingestConfiguredDiscoverySources } = await import('../catalog-discovery.js')
    // The config object is frozen by type only; the test swaps one key and restores it.
    const config = readOnlyConfig as { -readonly [K in keyof typeof readOnlyConfig]: (typeof readOnlyConfig)[K] }
    const saved = config.catalogDiscoverySources
    config.catalogDiscoverySources = ['x402_bazaar', 'circle']
    try {
      const { db } = fakeDb()
      const seen: string[] = []
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        seen.push(url)
        if (url.startsWith(config.catalogDiscoveryUrl)) return new Response('down', { status: 503 })
        return bazaarPage([])
      })

      const reports = await ingestConfiguredDiscoverySources(db, fetchMock as unknown as typeof fetch)

      expect(reports.map((r) => r.index)).toEqual(['x402_bazaar', 'circle'])
      expect(reports[0].error).toMatch(/x402_bazaar.*503/)
      expect(reports[1]).toMatchObject({ index: 'circle', result: { scanned: 0 } })
      expect(seen[1]).toContain(config.catalogDiscoveryCircleUrl)
    } finally {
      config.catalogDiscoverySources = saved
    }
  })
})
