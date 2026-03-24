import test from 'node:test'
import assert from 'node:assert/strict'

import { createBadgeServer } from './server.js'

async function withServer(options, run) {
  const server = createBadgeServer({
    logger: () => {},
    ...options,
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  try {
    await run(baseUrl)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  }
}

test('returns a badge for custom messages without touching npm', async () => {
  let calls = 0
  await withServer({
    fetchImpl: async () => {
      calls += 1
      throw new Error('unexpected fetch')
    },
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/badge.svg?message=ready`)
    const body = await res.text()

    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /image\/svg\+xml/)
    assert.match(body, />ready</)
    assert.equal(calls, 0)
  })
})

test('caches version lookups for repeated package requests', async () => {
  let calls = 0
  await withServer({
    fetchImpl: async () => {
      calls += 1
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: '1.2.3' }),
      }
    },
  }, async (baseUrl) => {
    const first = await fetch(`${baseUrl}/badge.svg?pkg=react`)
    const second = await fetch(`${baseUrl}/badge.svg?pkg=react`)

    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal(calls, 1)
  })
})

test('coalesces concurrent version lookups for the same package', async () => {
  let calls = 0
  let releaseFetch
  const gate = new Promise((resolve) => {
    releaseFetch = resolve
  })

  await withServer({
    fetchImpl: async () => {
      calls += 1
      await gate
      return {
        ok: true,
        status: 200,
        json: async () => ({ version: '9.9.9' }),
      }
    },
  }, async (baseUrl) => {
    const first = fetch(`${baseUrl}/badge.svg?pkg=react`)
    const second = fetch(`${baseUrl}/badge.svg?pkg=react`)
    releaseFetch()

    const [res1, res2] = await Promise.all([first, second])

    assert.equal(res1.status, 200)
    assert.equal(res2.status, 200)
    assert.equal(calls, 1)
  })
})

test('returns 504 when the npm registry request times out', async () => {
  await withServer({
    fetchTimeoutMs: 25,
    fetchImpl: async (_url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        const err = new Error('aborted')
        err.name = 'AbortError'
        reject(err)
      })
    }),
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/badge.svg?pkg=react`)
    const body = await res.text()

    assert.equal(res.status, 504)
    assert.match(body, /npm registry timeout/)
  })
})

test('uses the default package with version-backed cache headers', async () => {
  await withServer({
    defaultPkg: 'react',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ version: '1.2.3' }),
    }),
  }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/badge.svg`)
    const body = await res.text()

    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'public, max-age=120')
    assert.match(body, />v1.2.3</)
  })
})
