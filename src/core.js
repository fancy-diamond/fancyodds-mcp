// The Fancy Odds API MCP server: documentation tools that need no key, and read-only data tools
// that call the API with a key. Used by both entry points: stdio.js (runs on your machine with
// your own key) and http.js (the hosted copy, which uses a shared sandbox demo key).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import * as z from 'zod'

export const VERSION = '1.0.1'

export const BRAND = {
  key: 'fancyodds',
  name: 'Fancy Odds',
  api: 'Fancy Odds API',
  domain: 'fancyodds.live',
  site: 'https://fancyodds.live',
  docs: 'https://docs.fancyodds.live',
  sandbox: 'https://api-sandbox.fancyodds.live',
  live: 'https://api.fancyodds.live',
  keyEnv: 'FANCYODDS_KEY',
  baseEnv: 'FANCYODDS_BASE_URL',
}

const HOUR = 3600_000
const MAX_TEXT = 60_000 // characters of JSON handed back to the model in one answer
const UA = `fancyodds-mcp/${VERSION}`

// ---------- documentation ----------

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, "'").replace(/&rarr;/g, '->').replace(/&mdash;|&ndash;/g, '-')
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))

/** The readable text of a page: its <main> if it has one, with headings kept as "## " lines. */
export function htmlToText(html) {
  const main = /<main[\s\S]*?<\/main>/i.exec(html)
  let s = (main ? main[0] : html)
    .replace(/<(script|style|nav|footer|svg|aside|form|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<h[1-6][^>]*>/gi, '\n\n## ').replace(/<\/h[1-6]>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ').replace(/<(br|\/p|\/div|\/tr|\/pre|\/table|\/section|\/dd|\/dt)[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, '')
  s = decode(s).replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return s
}

/** Follows "#/components/..." references, to a fixed depth so a self-referencing schema ends. */
export function resolveRefs(node, spec, depth = 6) {
  if (!node || typeof node !== 'object' || depth < 0) return node
  if (Array.isArray(node)) return node.map((x) => resolveRefs(x, spec, depth))
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
    const target = node.$ref.slice(2).split('/').reduce((o, k) => (o == null ? o : o[k]), spec)
    return target === undefined ? node : resolveRefs(target, spec, depth - 1)
  }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolveRefs(v, spec, depth)]))
}

const words = (s) => (String(s).toLowerCase().match(/[a-z0-9_/{}.-]{2,}/g) || [])

export class Docs {
  constructor(brand, fetchImpl = fetch) {
    this.brand = brand
    this.fetch = fetchImpl
    this.cache = new Map() // url -> { at, value }
  }

  async get(url, as) {
    const hit = this.cache.get(url)
    if (hit && Date.now() - hit.at < HOUR) return hit.value
    const res = await this.fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`${url} answered ${res.status}`)
    const value = as === 'json' ? await res.json() : await res.text()
    this.cache.set(url, { at: Date.now(), value })
    return value
  }

  spec() { return this.get(`${this.brand.docs}/openapi.json`, 'json') }

  /** Every operation in the spec as { method, path, op }. */
  async operations() {
    const spec = await this.spec()
    const out = []
    for (const [path, item] of Object.entries(spec.paths || {})) {
      for (const [method, op] of Object.entries(item)) {
        if (op && typeof op === 'object' && op.responses) out.push({ method: method.toUpperCase(), path, op })
      }
    }
    return out
  }

  /** The pages the site lists for agents, as { title, url }. */
  async pages() {
    const index = await this.get(`${this.brand.site}/llms.txt`, 'text')
    const out = []
    for (const m of index.matchAll(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g)) {
      const url = m[2]
      if (this.allowed(url) && !/[#?]|\.json$/.test(url) && !out.some((p) => p.url === url)) out.push({ title: m[1], url })
    }
    return out
  }

  /** Only this brand's own site and reference are ever fetched. */
  allowed(url) {
    try {
      const u = new URL(url)
      return u.protocol === 'https:' && (u.hostname === this.brand.domain || u.hostname === `docs.${this.brand.domain}`)
    } catch { return false }
  }

  async page(url) {
    if (!this.allowed(url)) throw new Error(`Only pages on ${this.brand.domain} and docs.${this.brand.domain} can be read.`)
    return htmlToText(await this.get(url, 'text'))
  }

  /** Everything searchable: one entry per endpoint, and one per section of each page. */
  async entries() {
    if (this.built && Date.now() - this.built.at < HOUR) return this.built.value
    const value = []
    for (const { method, path, op } of await this.operations()) {
      const params = (op.parameters || []).map((p) => `${p.name} ${p.description || ''}`).join(' ')
      value.push({ kind: 'endpoint', title: `${method} ${path}`, where: `${method} ${path}`, text: `${op.summary || ''}. ${op.description || ''} ${params}`.trim() })
    }
    const pages = await this.pages()
    const texts = await Promise.all(pages.map((p) => this.page(p.url).catch(() => '')))
    pages.forEach((p, i) => {
      for (const section of texts[i].split(/\n\n(?=## )/)) {
        const text = section.trim()
        if (text.length < 40) continue
        const heading = /^## (.+)/.exec(text)?.[1]
        value.push({ kind: 'page', title: heading && heading !== p.title ? `${p.title}: ${heading}` : p.title, where: p.url, text })
      }
    })
    this.built = { at: Date.now(), value }
    return value
  }

  async search(query, limit = 8) {
    const terms = [...new Set(words(query))]
    if (!terms.length) return []
    const entries = await this.entries()
    const df = new Map(terms.map((t) => [t, entries.filter((e) => `${e.title} ${e.text}`.toLowerCase().includes(t)).length]))
    const scored = entries.map((e) => {
      const title = e.title.toLowerCase(), text = e.text.toLowerCase()
      let score = 0
      for (const t of terms) {
        const n = df.get(t)
        if (!n) continue
        const weight = Math.log(1 + entries.length / n)
        score += weight * (4 * (title.includes(t) ? 1 : 0) + Math.min(5, text.split(t).length - 1))
      }
      return { e, score }
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit)
    return scored.map(({ e }) => {
      const lower = e.text.toLowerCase()
      const at = Math.max(0, Math.min(...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0), lower.length) - 80)
      return { kind: e.kind, title: e.title, where: e.where, snippet: `${at ? '…' : ''}${e.text.slice(at, at + 420).replace(/\n+/g, ' ')}${at + 420 < e.text.length ? '…' : ''}` }
    })
  }
}

// ---------- the API ----------

/** Hides who won and the result value, keeping the shape. The hosted demo does this so it is no use as a free results feed. */
export function maskResults(node) {
  if (Array.isArray(node)) { node.forEach(maskResults); return node }
  if (!node || typeof node !== 'object') return node
  if (node.winner && typeof node.winner === 'object') node.winner = { ...node.winner, id: 'rn_hidden', name: '•••' }
  if (node.result !== undefined && node.result !== null && typeof node.result !== 'object') node.result = '•••'
  for (const v of Object.values(node)) maskResults(v)
  return node
}

/** Spaces calls out and refuses when too many wait: one shared key has one rate limit. */
export function throttle(gapMs, maxWaiting) {
  let tail = Promise.resolve(), waiting = 0
  return (fn) => {
    if (waiting >= maxWaiting) return Promise.reject(new Error('The shared demo is busy. Try again in a few seconds, or run this server locally with your own key.'))
    waiting++
    const run = tail.then(fn)
    tail = run.catch(() => {}).then(() => new Promise((r) => setTimeout(r, gapMs))).finally(() => { waiting-- })
    return run
  }
}

export class Api {
  /** opts: { key, base, demo, fetchImpl, queue, cacheMs, retryMs } */
  constructor(brand, opts = {}) {
    this.brand = brand
    this.key = opts.key || ''
    this.base = (opts.base || (this.key.startsWith('fg_live_') ? brand.live : brand.sandbox)).replace(/\/+$/, '')
    this.demo = !!opts.demo
    this.fetch = opts.fetchImpl || fetch
    this.queue = opts.queue || ((fn) => fn())
    this.cacheMs = opts.cacheMs || 0
    this.retryMs = opts.retryMs ?? 1100
    this.cache = new Map()
  }

  noKey() {
    return `No API key is set, so data tools are off; the documentation tools still work. Ask for a sandbox key at ${this.brand.site}/#contact, then set ${this.brand.keyEnv} in this server's environment. Keys work only from the server addresses you gave ${this.brand.name}.`
  }

  async call(path, query = {}) {
    if (!this.key) return { ok: false, text: this.noKey() }
    const url = new URL(this.base + path)
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v))
    const id = url.toString()
    const hit = this.cache.get(id)
    if (hit && Date.now() - hit.at < this.cacheMs) return hit.value
    const value = await this.queue(async () => {
      const ask = () => this.fetch(url, { headers: { 'x-api-key': this.key, accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(20_000) })
      let res
      try {
        res = await ask()
        // over the rate limit: wait out the second and ask once more, so a burst of tool calls still gets answers
        if (res.status === 429) { await res.text().catch(() => {}); await new Promise((r) => setTimeout(r, this.retryMs)); res = await ask() }
      } catch (e) { return { ok: false, text: `The API could not be reached (${e.name === 'TimeoutError' ? 'timed out after 20 s' : e.message}).` } }
      const body = await res.text()
      if (!res.ok) return { ok: false, text: this.explain(res.status, body) }
      let data
      try { data = JSON.parse(body) } catch { return { ok: true, text: body.slice(0, MAX_TEXT) } }
      if (this.demo) maskResults(data)
      return { ok: true, text: clip(JSON.stringify(data, null, 1)) }
    })
    if (this.cacheMs && value.ok) {
      this.cache.set(id, { at: Date.now(), value })
      if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value)
    }
    return value
  }

  explain(status, body) {
    let message = body.slice(0, 400)
    try { const j = JSON.parse(body); message = j.error?.message || j.message || j.error || message } catch {}
    const hint = {
      401: `The key was not accepted. Check ${this.brand.keyEnv}.`,
      403: `A key works only on its own base URL (fg_test_ on ${this.brand.sandbox}, fg_live_ on ${this.brand.live}) and only from the server addresses on the client's allowlist. If the message mentions the allowlist, ask ${this.brand.name} to add this machine's public address.`,
      404: 'No such event or market. Ids are opaque: pass them exactly as another call returned them.',
      429: 'Too many requests. The sandbox allows 2 a second; wait a moment and try again.',
      503: 'The feed is not available right now. Try again shortly.',
    }[status] || ''
    return `The API answered ${status}: ${typeof message === 'string' ? message : JSON.stringify(message)}${hint ? `\n${hint}` : ''}`
  }
}

function clip(text) {
  if (text.length <= MAX_TEXT) return text
  return `${text.slice(0, MAX_TEXT)}\n… cut at ${MAX_TEXT} of ${text.length} characters. Ask for less: one sport, one competition, or fewer events.`
}

// ---------- the server ----------

const text = (s, isError = false) => ({ content: [{ type: 'text', text: s }], ...(isError ? { isError: true } : {}) })
const readOnly = (title) => ({ title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true })

function instructions(brand, api) {
  return [
    `${brand.api}: live odds and results for sports platforms (cricket fancy and session markets, bookmaker, match odds; also soccer, tennis and more), server to server.`,
    'Use search_docs and get_endpoint before writing integration code, and never invent an endpoint, field or id format: the reference is the contract.',
    api.demo ? 'This is the hosted copy. Its data tools use a shared sandbox demo key: real-time prices, low rate limits, and results shown as "•••". For your own key, sandbox or live, run the local server (see the setup page).'
      : api.key ? `Data tools call ${api.base} with the key in ${brand.keyEnv}.` : `Data tools are off until ${brand.keyEnv} is set; documentation tools work without it.`,
    'For live prices an integration should hold one SSE stream (GET /v1/stream) and not poll; these tools give snapshots for exploring and testing only.',
    'Ids (ev_…, mk_…, rn_…, cp_…) are opaque: pass them exactly as returned. Read a market\'s "format" before using "price". A market is active only on status OPEN.',
  ].join('\n')
}

/** Builds one MCP server. `api` and `docs` may be shared between servers (the hosted copy makes a server per request). */
export function createServer({ brand = BRAND, api, docs } = {}) {
  api ||= new Api(brand)
  docs ||= new Docs(brand)
  const server = new McpServer({ name: `${brand.key}-mcp`, title: brand.api, version: VERSION, websiteUrl: brand.site }, { instructions: instructions(brand, api) })
  const guard = (fn) => async (args) => {
    try { return await fn(args) } catch (e) { return text(e.message || String(e), true) }
  }
  const data = async (path, query) => { const r = await api.call(path, query); return text(r.text, !r.ok) }

  // documentation: no key needed
  server.registerTool('search_docs', {
    description: `Search the ${brand.api} reference and guides. Returns matching endpoints and guide sections with a snippet. Use this first for any question about how the API works (fancy and session markets, bookmaker rates, the stream, results and settlement, errors, limits).`,
    inputSchema: { query: z.string().min(2).max(200).describe('What to look for, in plain words, such as "settle fancy markets" or "resume stream after disconnect"') },
    annotations: readOnly('Search the docs'),
  }, guard(async ({ query }) => {
    const hits = await docs.search(query)
    if (!hits.length) return text(`Nothing in the docs matches "${query}". Try other words, or list_endpoints to see everything the API offers.`)
    return text(hits.map((h, i) => `${i + 1}. [${h.kind}] ${h.title}\n   ${h.where}\n   ${h.snippet}`).join('\n\n') + '\n\nNext: get_endpoint for an endpoint, read_page for a guide.')
  }))

  server.registerTool('list_endpoints', {
    description: `List every endpoint of the ${brand.api} with a one-line summary.`,
    inputSchema: {},
    annotations: readOnly('List the endpoints'),
  }, guard(async () => {
    const ops = await docs.operations()
    return text(`Base URLs: ${brand.sandbox} (sandbox, fg_test_ keys) and ${brand.live} (live, fg_live_ keys). Key in the X-API-Key header.\n\n` + ops.map((o) => `${o.method} ${o.path}: ${o.op.summary || ''}`).join('\n'))
  }))

  server.registerTool('get_endpoint', {
    description: 'The full definition of one endpoint from the OpenAPI contract: parameters, response schema, error answers and a curl example.',
    inputSchema: {
      path: z.string().min(2).max(120).describe('The path, such as /v1/events/{id} (from list_endpoints or search_docs)'),
      method: z.string().max(10).optional().describe('HTTP method; GET if left out'),
    },
    annotations: readOnly('Read one endpoint'),
  }, guard(async ({ path, method }) => {
    const ops = await docs.operations(), want = (method || 'GET').toUpperCase()
    const norm = (p) => p.replace(/\{[^}]+\}/g, '{}').replace(/\/+$/, '')
    const found = ops.find((o) => o.method === want && o.path === path) || ops.find((o) => o.method === want && norm(o.path) === norm(path)) || ops.find((o) => o.path.includes(path.replace(/^\/?v1/, '')) && o.method === want)
    if (!found) return text(`No ${want} ${path} in the API. The endpoints are:\n${ops.map((o) => `${o.method} ${o.path}`).join('\n')}`, true)
    const op = resolveRefs(found.op, await docs.spec())
    const query = (op.parameters || []).filter((p) => p.in === 'query' && p.required).map((p) => `${p.name}=${p.example ?? '…'}`).join('&')
    const curl = `curl -H "X-API-Key: $${brand.keyEnv}" "${brand.sandbox}${found.path.replace(/\{(\w+)\}/g, (m, n) => (op.parameters || []).find((p) => p.name === n)?.example ?? `<${n}>`)}${query ? `?${query}` : ''}"`
    return text(clip(`${found.method} ${found.path}\n${op.summary || ''}\n\n${curl}\n\n${JSON.stringify({ description: op.description, parameters: op.parameters, responses: op.responses }, null, 1)}`))
  }))

  server.registerTool('read_page', {
    description: `Read one page of the ${brand.name} site or API reference as plain text. Pass a URL returned by search_docs, or leave it out to get the list of pages.`,
    inputSchema: { url: z.string().max(300).optional().describe(`A page on ${brand.domain} or docs.${brand.domain}`) },
    annotations: readOnly('Read a docs page'),
  }, guard(async ({ url }) => {
    if (!url) return text((await docs.pages()).map((p) => `${p.title}\n   ${p.url}`).join('\n'))
    return text(clip(await docs.page(url)))
  }))

  // data: read-only calls with the key
  const id = (what) => z.string().min(3).max(80).describe(`${what} id, exactly as another call returned it`)
  const tool = (name, title, description, inputSchema, run) => server.registerTool(name, { description, inputSchema, annotations: readOnly(title) }, guard(run))

  tool('get_account', 'Who the key belongs to', 'The client behind the key: its sports and its limits (streams, events per stream, delay, requests per second). Call this first when testing a key.', {}, () => data('/v1/me'))
  tool('list_sports', 'List sports', 'The sports this key receives, with the number of events in each.', {}, () => data('/v1/sports'))
  tool('list_competitions', 'List competitions', 'Competitions that have events now.', { sport: z.string().max(40).optional().describe('A sport from list_sports, such as cricket') },
    ({ sport }) => data('/v1/competitions', { sport }))
  tool('list_events', 'List events', 'Events (matches) without prices: id, name, start time, state. Use the ids with get_event or get_odds.', {
    sport: z.string().max(40).optional().describe('A sport from list_sports'),
    state: z.enum(['inplay', 'upcoming']).optional().describe('inplay = being played now; upcoming = not started'),
    competition: z.string().max(80).optional().describe('A competition id (cp_…) from list_competitions'),
  }, (q) => data('/v1/events', q))
  tool('get_event', 'One event with prices', 'One event with every market, runner, price and status: match odds, bookmaker, fancy and session lines. Can be long for a cricket match.', { id: id('The event (ev_…)') },
    ({ id }) => data(`/v1/events/${encodeURIComponent(id)}`))
  tool('get_odds', 'Odds for several events', 'Current markets and prices for up to 50 events in one call, plus a "next" token for get_changes.', {
    events: z.array(z.string().min(3).max(80)).min(1).max(50).describe('Event ids (ev_…)'),
  }, ({ events }) => data('/v1/odds', { events }))
  tool('get_changes', 'Changes since a token', 'What changed since a token, for clients that poll: the same messages a stream would have sent. Leave "since" out to get a starting token.', {
    since: z.string().max(200).optional().describe('The "next" token from get_odds or a previous get_changes'),
    events: z.array(z.string().min(3).max(80)).max(50).optional().describe('Limit to these event ids'),
  }, (q) => data('/v1/changes', q))
  tool('list_results', 'Result entries in order', `Result entries in order: SETTLED, CORRECTED, VOIDED and UNSETTLED actions with a sequence number.${api.demo ? ' On this hosted demo the winner and result value are hidden.' : ''}`, {
    since: z.string().max(200).optional().describe('Continue after this token or sequence'),
    limit: z.number().int().min(1).max(500).optional().describe('How many entries, 100 if left out'),
  }, ({ since, limit }) => data('/v1/results', { since, limit: limit ?? 100 }))
  tool('get_market_result', 'Result of one market', 'The current result of one market.', { id: id('The market (mk_…)') }, ({ id }) => data(`/v1/markets/${encodeURIComponent(id)}/result`))
  tool('get_event_results', 'Results of one event', 'Every market of one event with its result, settled or still pending.', { id: id('The event (ev_…)') }, ({ id }) => data(`/v1/events/${encodeURIComponent(id)}/results`))

  return server
}
