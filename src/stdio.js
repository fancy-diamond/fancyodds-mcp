#!/usr/bin/env node
// Runs the Fancy Odds API MCP server on your own machine, over stdio. Your key stays here and
// calls leave from your own address, which is what the API's allowlist expects.
//
//   FANCYODDS_KEY        your key (fg_test_… or fg_live_…). Optional: without it only the documentation tools work.
//   FANCYODDS_BASE_URL   optional: a base URL, if it is not the one the key's prefix implies.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Api, BRAND, createServer, throttle, VERSION } from './core.js'

const arg = process.argv[2]
if (arg === '--version' || arg === '-v') { console.log(VERSION); process.exit(0) }
if (arg === '--help' || arg === '-h') {
  console.log(`fancyodds-mcp ${VERSION}: the ${BRAND.api} as an MCP server (stdio).

Set ${BRAND.keyEnv} to your API key to turn the data tools on. Setup for each client: ${BRAND.site}/mcp`)
  process.exit(0)
}

const key = (process.env[BRAND.keyEnv] || '').trim()
// a sandbox key allows 2 requests a second, and an agent fires tool calls faster than that: space them out
const api = new Api(BRAND, { key, base: (process.env[BRAND.baseEnv] || '').trim() || undefined, queue: key.startsWith('fg_test_') ? throttle(550, 40) : undefined })
await createServer({ api }).connect(new StdioServerTransport())
// stdout carries the protocol, so anything for a person goes to stderr
console.error(`fancyodds-mcp ${VERSION} ready. ${api.key ? `Data tools use ${api.base}.` : `No ${BRAND.keyEnv}: documentation tools only.`}`)
