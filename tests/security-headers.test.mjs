import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
const route = config.headers.find(({ source }) => source === '/(.*)')
const headers = new Map(route.headers.map(({ key, value }) => [key.toLowerCase(), value]))
const csp = headers.get('content-security-policy')
const directives = new Map(csp.split(';').map((directive) => {
  const [name, ...values] = directive.trim().split(/\s+/)
  return [name, values]
}))

test('Vercel applies required security headers to every route', () => {
  assert.ok(route)
  assert.equal(headers.get('x-frame-options'), 'DENY')
  assert.equal(headers.get('x-content-type-options'), 'nosniff')
  assert.equal(headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
  assert.ok(headers.has('permissions-policy'))
  assert.equal(headers.get('strict-transport-security'), 'max-age=63072000; includeSubDomains; preload')
})

test('CSP blocks framing without unsafe script evaluation and allows required app resources', () => {
  assert.deepEqual(directives.get('frame-ancestors'), ["'none'"])
  assert.deepEqual(directives.get('frame-src'), ["'none'"])
  assert.deepEqual(directives.get('script-src'), ["'self'"])
  assert.ok(!csp.includes("'unsafe-eval'"))
  assert.ok(directives.get('style-src').includes("'unsafe-inline'"))
  assert.ok(directives.get('img-src').includes('https://image.tmdb.org'))
  assert.ok(directives.get('connect-src').includes('https://api.themoviedb.org'))
  assert.ok(directives.get('connect-src').some((source) => source.endsWith('.supabase.co')))
  assert.ok(directives.get('connect-src').some((source) => source.startsWith('wss://')))
})
