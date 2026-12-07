// Checks the parts that need no network: page text, reference lookups, search, masking and spacing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Api, BRAND, Docs, htmlToText, maskResults, resolveRefs, throttle } from '../src/core.js'

const SPEC = {
  paths: {
    '/v1/events/{id}': { get: { summary: 'One event with every market and price', parameters: [{ name: 'id', in: 'path', required: true, example: 'ev_1' }], responses: { 200: { $ref: '#/components/responses/Ok' } } } },
    '/v1/results': { get: { summary: 'Every result entry, in order', description: 'Settle fancy and session markets from these.', responses: { 200: { description: 'ok' } } } },
  },
  components: { responses: { Ok: { description: 'the event', schema: { $ref: '#/components/schemas/Loop' } } }, schemas: { Loop: { child: { $ref: '#/components/schemas/Loop' } } } },
}
const LLMS = `# Site\n- [How to settle fancy markets](${BRAND.site}/guides/settle)\n- [Elsewhere](https://example.com/x)\n- [Spec](${BRAND.docs}/openapi.json)\n`
const PAGE = '<html><nav>menu</nav><main><h1>How to settle fancy markets</h1><p>Wait for the result &amp; settle each session line.</p><h2>Voids</h2><p>A voided market is refunded in full to every player.</p></main><footer>foot</footer></html>'
const fakeFetch = async (url) => {
  const u = String(url)
  const body = u.endsWith('/openapi.json') ? JSON.stringify(SPEC) : u.endsWith('/llms.txt') ? LLMS : PAGE
  return { ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body }
}

test('page text keeps the main content and headings only', () => {
  const t = htmlToText(PAGE)
  assert.match(t, /^## How to settle fancy markets/)
  assert.match(t, /result & settle/)
  assert.doesNotMatch(t, /menu|foot/)
})

test('references are followed, and a loop ends', () => {
  const op = resolveRefs(SPEC.paths['/v1/events/{id}'].get, SPEC)
  assert.equal(op.responses[200].description, 'the event')
  assert.ok(JSON.stringify(op).length < 5000)
})

test('only the brand\'s own pages are listed and read', async () => {
  const docs = new Docs(BRAND, fakeFetch)
  assert.deepEqual((await docs.pages()).map((p) => p.url), [`${BRAND.site}/guides/settle`])
  await assert.rejects(() => docs.page('https://example.com/x'), /Only pages on/)
  await assert.rejects(() => docs.page(`http://${BRAND.domain}/x`), /Only pages on/)
})

test('search finds endpoints and guide sections', async () => {
  const docs = new Docs(BRAND, fakeFetch)
  const hits = await docs.search('settle fancy result')
  assert.ok(hits.some((h) => h.kind === 'endpoint' && h.where === 'GET /v1/results'))
  assert.ok(hits.some((h) => h.kind === 'page' && h.where.endsWith('/guides/settle')))
  assert.equal((await docs.search('voided refunded'))[0].title, 'How to settle fancy markets: Voids')
  assert.deepEqual(await docs.search('zzzzqq'), [])
})

test('the demo hides who won, at any depth, and keeps the shape', () => {
  const d = maskResults({ markets: [{ id: 'mk_1', action: 'SETTLED', winner: { id: 'rn_9', name: 'India' }, result: 42 }, { id: 'mk_2', result: null }], results: [{ result: 'YES' }] })
  assert.deepEqual(d.markets[0].winner, { id: 'rn_hidden', name: '•••' })
  assert.equal(d.markets[0].result, '•••')
  assert.equal(d.markets[0].action, 'SETTLED')
  assert.equal(d.markets[1].result, null)
  assert.equal(d.results[0].result, '•••')
})

test('a key picks its own base URL, and no key means no call', async () => {
  assert.equal(new Api(BRAND, { key: 'fg_test_x' }).base, BRAND.sandbox)
  assert.equal(new Api(BRAND, { key: 'fg_live_x' }).base, BRAND.live)
  let called = 0
  const r = await new Api(BRAND, { fetchImpl: async () => { called++ } }).call('/v1/me')
  assert.equal(r.ok, false)
  assert.equal(called, 0)
})

test('calls carry the key in a header, never in the URL, and errors are explained', async () => {
  let seen
  const api = new Api(BRAND, { key: 'fg_test_x', fetchImpl: async (url, init) => { seen = { url: String(url), init }; return { ok: false, status: 403, text: async () => '{"error":{"message":"request IP is not on this client\'s allowlist"}}' } } })
  const r = await api.call('/v1/events', { sport: 'cricket', state: undefined, events: ['a', 'b'] })
  assert.equal(seen.url, `${BRAND.sandbox}/v1/events?sport=cricket&events=a%2Cb`)
  assert.equal(seen.init.headers['x-api-key'], 'fg_test_x')
  assert.ok(!seen.url.includes('fg_test'))
  assert.equal(r.ok, false)
  assert.match(r.text, /answered 403: request IP is not on this client's allowlist\n.*allowlist/)
})

test('a rate-limited call is asked once more', async () => {
  let n = 0
  const api = new Api(BRAND, { key: 'fg_test_x', retryMs: 5, fetchImpl: async () => (++n === 1 ? { ok: false, status: 429, text: async () => '{}' } : { ok: true, status: 200, text: async () => '{"sports":[]}' }) })
  const r = await api.call('/v1/sports')
  assert.equal(n, 2)
  assert.equal(r.ok, true)
})

test('the shared key is spaced out and refuses a long queue', async () => {
  const run = throttle(30, 2), started = []
  const job = () => run(async () => { started.push(Date.now()) })
  const all = [job(), job(), job()]
  await assert.rejects(all[2], /busy/)
  await Promise.all(all.slice(0, 2))
  assert.ok(started[1] - started[0] >= 25)
})
