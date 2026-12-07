#!/usr/bin/env node
// The hosted copy of the Fancy Odds API MCP server (Streamable HTTP, no sessions). Anyone can
// connect: documentation tools need nothing, and data tools use one shared sandbox demo key
// with results hidden. A client's own key never goes through here; for that, run stdio.js.
//
//   PORT           port to listen on (default 8080)
//   DEMO_KEY       the shared sandbox key (fg_test_…). Without it the data tools are off.
//   PUBLIC_HOSTS   comma-separated host names this server answers on (default: mcp.fancyodds.live)
//   BRANDS         optional JSON: { "<host>": { ...brand fields, "demoKeyEnv": "NAME" } } to serve more brands by host
//   PER_MINUTE     data calls one caller may make a minute (default 30)
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js'
import { Api, BRAND, Docs, createServer, throttle, VERSION } from './core.js'

const PORT = +process.env.PORT || 8080
const PER_MINUTE = +process.env.PER_MINUTE || 30
const extra = process.env.BRANDS ? JSON.parse(process.env.BRANDS) : {}
const byHost = new Map()
const add = (host, brand, key) => {
  if (key && !key.startsWith('fg_test_')) throw new Error(`${host}: the demo key must be a sandbox key`)
  // one shared key = one rate limit: calls are spaced out, and identical ones within 5 s are answered from memory
  byHost.set(host, { brand, docs: new Docs(brand), api: new Api(brand, { key, base: brand.sandbox, demo: true, queue: throttle(600, 25), cacheMs: 5000 }) })
}
for (const host of (process.env.PUBLIC_HOSTS || `mcp.${BRAND.domain}`).split(',').map((h) => h.trim()).filter(Boolean)) add(host, BRAND, (process.env.DEMO_KEY || '').trim())
for (const [host, b] of Object.entries(extra)) add(host, { ...BRAND, ...b }, (process.env[b.demoKeyEnv || 'DEMO_KEY'] || '').trim())
const fallback = [...byHost.values()][0]
const siteOf = (req) => byHost.get(String(req.headers.host || '').split(':')[0].toLowerCase()) || fallback

// how many data calls each caller made in the current minute
const used = new Map()
setInterval(() => used.clear(), 60_000).unref()
const caller = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?'

const app = createMcpExpressApp({ host: '::' })
app.disable('x-powered-by')
app.get('/healthz', (req, res) => res.type('text/plain').send('ok'))
app.get('/', (req, res) => {
  const { brand, api } = siteOf(req)
  res.type('text/plain').send(`${brand.api} MCP server ${VERSION}\n\nEndpoint: https://${req.headers.host}/mcp (Streamable HTTP)\nSetup:    ${brand.site}/mcp\nDocs:     ${brand.docs}/\n\nDocumentation tools need no key. Data tools here use a shared sandbox demo key${api.key ? '' : ' (not set at the moment)'}, with results hidden.\nFor your own key, run the local server: see the setup page.\n`)
})
app.post('/mcp', async (req, res) => {
  const site = siteOf(req), who = caller(req)
  // a tools/call for a data tool counts against the caller's minute
  const calls = (Array.isArray(req.body) ? req.body : [req.body]).filter((m) => m?.method === 'tools/call' && !/^(search_docs|list_endpoints|get_endpoint|read_page)$/.test(m.params?.name || ''))
  if (calls.length) {
    const n = (used.get(who) || 0) + calls.length
    used.set(who, n)
    if (n > PER_MINUTE) {
      return res.status(200).json({ jsonrpc: '2.0', id: calls[0].id ?? null, result: { isError: true, content: [{ type: 'text', text: `The shared demo allows ${PER_MINUTE} data calls a minute for each caller. Wait a minute, or run the local server with your own key: ${site.brand.site}/mcp` }] } })
    }
  }
  const server = createServer(site)
  try {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => { transport.close(); server.close() })
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (e) {
    console.error('mcp request failed:', e.message)
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null })
  }
})
const notAllowed = (req, res) => res.status(405).set('allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null })
app.get('/mcp', notAllowed)
app.delete('/mcp', notAllowed)

app.listen(PORT, () => console.log(`fancyodds-mcp ${VERSION} on ${PORT}: ${[...byHost].map(([h, s]) => `${h}${s.api.key ? '' : ' (no demo key)'}`).join(', ')}`))
