import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('./storage-cleanup.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const { deleteAccountAfterStorageCleanup } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
)

const userId = '12345678-1234-4234-8234-123456789abc'
const otherUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
let tokenSequence = 0

function nextLeaseToken() {
  tokenSequence += 1
  return `00000000-0000-4000-8000-${String(tokenSequence).padStart(12, '0')}`
}

class MockBucket {
  objects = new Set()
  removedPaths = []
  listingError = null
  removalError = null
  partialRemovalCount = 0
  listCalls = 0
  removeCalls = 0

  async list(folder, { limit, offset }) {
    this.listCalls += 1
    if (this.listingError) return { data: null, error: this.listingError }

    const prefix = `${folder}/`
    const entries = new Map()
    for (const objectPath of this.objects) {
      if (!objectPath.startsWith(prefix)) continue
      const remainder = objectPath.slice(prefix.length)
      const [name, ...nestedPath] = remainder.split('/')
      entries.set(name, nestedPath.length
        ? { name, id: null, metadata: null }
        : { name, id: `id:${objectPath}`, metadata: { size: 1 } })
    }

    const sorted = [...entries.values()].sort((left, right) => left.name.localeCompare(right.name))
    return { data: sorted.slice(offset, offset + limit), error: null }
  }

  async remove(paths) {
    this.removeCalls += 1
    this.removedPaths.push(...paths)
    if (this.removalError) return { data: null, error: this.removalError }

    const removeCount = this.partialRemovalCount || paths.length
    for (const objectPath of paths.slice(0, removeCount)) this.objects.delete(objectPath)
    if (this.partialRemovalCount) {
      this.partialRemovalCount = 0
      return { data: null, error: { message: 'synthetic partial removal failure' } }
    }
    return { data: paths.map(() => ({})), error: null }
  }
}

class LargeFlatBucket extends MockBucket {
  constructor(paths) {
    super()
    this.objects = new Set(paths)
    this.sortedPaths = paths.slice().sort()
  }

  async list(folder, { limit, offset }) {
    this.listCalls += 1
    const prefix = `${folder}/`
    const data = this.sortedPaths
      .filter((path) => this.objects.has(path) && path.startsWith(prefix))
      .slice(offset, offset + limit)
      .map((path) => ({
        name: path.slice(prefix.length),
        id: `id:${path}`,
        metadata: { size: 1 },
      }))
    return { data, error: null }
  }
}

class StaleOnceBucket extends MockBucket {
  staleResponse = null
  previousResponse = null

  async list(folder, options) {
    if (this.staleResponse) {
      const response = this.staleResponse
      this.staleResponse = null
      this.listCalls += 1
      return response
    }
    const response = await super.list(folder, options)
    this.previousResponse = {
      data: response.data?.map((entry) => ({ ...entry })) ?? null,
      error: response.error,
    }
    return response
  }

  async remove(paths) {
    const response = await super.remove(paths)
    this.staleResponse = this.previousResponse
    return response
  }
}

class StaleFolderOnceBucket extends MockBucket {
  savedRootEntries = null
  returnStaleRoot = false

  async list(folder, options) {
    if (folder === userId && this.returnStaleRoot) {
      this.returnStaleRoot = false
      this.listCalls += 1
      return { data: this.savedRootEntries, error: null }
    }

    const response = await super.list(folder, options)
    if (folder === userId && this.savedRootEntries === null) {
      this.savedRootEntries = response.data?.map((entry) => ({ ...entry })) ?? null
    }
    return response
  }

  async remove(paths) {
    const response = await super.remove(paths)
    this.returnStaleRoot = true
    return response
  }
}

function makeDeletionState() {
  const state = {
    cursorPath: null,
    leaseToken: null,
    leaseExpiresAt: 0,
    blocked: false,
  }

  return {
    state,
    begin: async (targetUserId, leaseToken) => {
      assert.equal(targetUserId, userId)
      state.blocked = true
      state.cursorPath ??= userId
      if (
        state.leaseToken
        && state.leaseToken !== leaseToken
        && state.leaseExpiresAt > Date.now()
      ) {
        return {
          data: { acquired: false, cursor_path: state.cursorPath, retry_after_ms: 1000 },
          error: null,
        }
      }

      state.leaseToken = leaseToken
      state.leaseExpiresAt = Date.now() + 90_000
      return {
        data: { acquired: true, cursor_path: state.cursorPath, retry_after_ms: 0 },
        error: null,
      }
    },
    advance: async (targetUserId, leaseToken, cursorPath) => {
      assert.equal(targetUserId, userId)
      assert.ok(cursorPath === userId || cursorPath.startsWith(`${userId}/`))
      if (state.leaseToken !== leaseToken || state.leaseExpiresAt <= Date.now()) {
        return { data: false, error: null }
      }
      state.cursorPath = cursorPath
      state.leaseExpiresAt = Date.now() + 90_000
      return { data: true, error: null }
    },
    release: async (targetUserId, leaseToken) => {
      assert.equal(targetUserId, userId)
      if (state.leaseToken !== leaseToken) return { data: false, error: null }
      state.leaseToken = null
      state.leaseExpiresAt = 0
      return { data: true, error: null }
    },
    expireLease: () => { state.leaseExpiresAt = 0 },
  }
}

async function runDeletion(bucket, backend, deleteUser, leaseToken = nextLeaseToken()) {
  return deleteAccountAfterStorageCleanup(
    bucket,
    userId,
    leaseToken,
    backend.begin,
    backend.advance,
    backend.release,
    deleteUser,
  )
}

async function runUntilComplete(bucket, backend, deleteUser) {
  let invocationCount = 0
  while (invocationCount < 10_000) {
    const beforeStorageCalls = bucket.listCalls + bucket.removeCalls
    const result = await runDeletion(bucket, backend, deleteUser)
    const storageCalls = bucket.listCalls + bucket.removeCalls - beforeStorageCalls
    assert.ok(storageCalls <= 12, `invocation used ${storageCalls} Storage calls`)
    invocationCount += 1
    if (result.status === 'complete') return invocationCount
  }
  assert.fail('cleanup did not complete within the test invocation limit')
}

test('large flat cleanup resumes in bounded invocations and preserves another user prefix', async () => {
  const paths = Array.from({ length: 25_001 }, (_, index) =>
    `${userId}/flat-${String(index).padStart(5, '0')}.webp`)
  const bucket = new LargeFlatBucket(paths)
  bucket.objects.add(`${otherUserId}/keep.webp`)
  const backend = makeDeletionState()
  let authCalls = 0

  const invocations = await runUntilComplete(bucket, backend, async (id) => {
    authCalls += 1
    assert.equal(id, userId)
    assert.deepEqual([...bucket.objects], [`${otherUserId}/keep.webp`])
    return { error: null }
  })

  assert.ok(invocations > 1)
  assert.equal(authCalls, 1)
  assert.equal(bucket.removedPaths.length, paths.length)
  assert.equal(backend.state.blocked, true)
})

test('deep and wide folder traversal resumes without retaining a folder stack', async () => {
  const bucket = new MockBucket()
  for (let index = 0; index < 121; index += 1) {
    bucket.objects.add(`${userId}/wide-${String(index).padStart(3, '0')}/cover.webp`)
  }
  let deepPath = userId
  for (let index = 0; index < 40; index += 1) {
    deepPath += `/folder-${String(index).padStart(2, '0')}`
  }
  bucket.objects.add(`${deepPath}/deep.webp`)

  const backend = makeDeletionState()
  let authCalls = 0
  const invocations = await runUntilComplete(bucket, backend, async () => {
    authCalls += 1
    assert.equal(bucket.objects.size, 0)
    return { error: null }
  })

  assert.ok(invocations > 1)
  assert.equal(authCalls, 1)
  assert.equal(backend.state.cursorPath, userId)
})

test('partial removal failure leaves the tombstone and safely resumes from the saved cursor', async () => {
  const bucket = new MockBucket()
  bucket.objects.add(`${userId}/a.webp`)
  bucket.objects.add(`${userId}/b.webp`)
  bucket.partialRemovalCount = 1
  const backend = makeDeletionState()
  let authCalls = 0

  await assert.rejects(
    runDeletion(bucket, backend, async () => {
      authCalls += 1
      return { error: null }
    }),
    /Storage removal failed/,
  )
  assert.equal(authCalls, 0)
  assert.equal(backend.state.blocked, true)
  assert.equal(backend.state.cursorPath, userId)
  assert.equal(backend.state.leaseToken, null)
  assert.equal(bucket.objects.size, 1)

  await runUntilComplete(bucket, backend, async () => {
    authCalls += 1
    assert.equal(bucket.objects.size, 0)
    return { error: null }
  })
  assert.equal(authCalls, 1)
})

test('listing failures release the lease but retain the tombstone for retry', async () => {
  const bucket = new MockBucket()
  bucket.objects.add(`${userId}/keep.webp`)
  bucket.listingError = { message: 'synthetic listing failure' }
  const backend = makeDeletionState()
  let authCalls = 0

  await assert.rejects(
    runDeletion(bucket, backend, async () => {
      authCalls += 1
      return { error: null }
    }),
    /Storage listing failed/,
  )
  assert.equal(authCalls, 0)
  assert.equal(backend.state.leaseToken, null)
  assert.equal(backend.state.blocked, true)

  bucket.listingError = null
  await runUntilComplete(bucket, backend, async () => {
    authCalls += 1
    return { error: null }
  })
  assert.equal(authCalls, 1)
})

test('a repeated stale page fails closed, then a later invocation can retry', async () => {
  const bucket = new StaleOnceBucket()
  bucket.objects.add(`${userId}/one.webp`)
  const backend = makeDeletionState()
  let authCalls = 0

  await assert.rejects(
    runDeletion(bucket, backend, async () => {
      authCalls += 1
      return { error: null }
    }),
    /did not reflect the previous successful removal/,
  )
  assert.equal(authCalls, 0)
  assert.equal(bucket.objects.size, 0)
  assert.equal(backend.state.blocked, true)
  assert.equal(backend.state.leaseToken, null)

  await runUntilComplete(bucket, backend, async () => {
    authCalls += 1
    return { error: null }
  })
  assert.equal(authCalls, 1)
})

test('a folder still listed after it was emptied fails closed and remains retryable', async () => {
  const bucket = new StaleFolderOnceBucket()
  bucket.objects.add(`${userId}/nested/one.webp`)
  const backend = makeDeletionState()
  let authCalls = 0

  await assert.rejects(
    runDeletion(bucket, backend, async () => {
      authCalls += 1
      return { error: null }
    }),
    /folder after cleanup had emptied it/,
  )
  assert.equal(authCalls, 0)
  assert.equal(bucket.objects.size, 0)
  assert.equal(backend.state.blocked, true)
  assert.equal(backend.state.leaseToken, null)

  await runUntilComplete(bucket, backend, async () => {
    authCalls += 1
    return { error: null }
  })
  assert.equal(authCalls, 1)
})

test('an active concurrent deletion lease prevents a second worker from listing or deleting', async () => {
  let releaseGate
  let signalListStarted
  const listStarted = new Promise((resolve) => { signalListStarted = resolve })
  const gate = new Promise((resolve) => { releaseGate = resolve })

  class GatedBucket extends MockBucket {
    gated = false

    async list(folder, options) {
      if (!this.gated) {
        this.gated = true
        signalListStarted()
        await gate
      }
      return super.list(folder, options)
    }
  }

  const bucket = new GatedBucket()
  bucket.objects.add(`${userId}/one.webp`)
  const backend = makeDeletionState()
  let authCalls = 0
  const firstWorker = runDeletion(bucket, backend, async () => {
    authCalls += 1
    return { error: null }
  })

  await listStarted
  const secondWorker = await runDeletion(bucket, backend, async () => {
    authCalls += 1
    return { error: null }
  })
  assert.deepEqual(secondWorker, { status: 'pending', removedCount: 0, retryAfterMs: 1000 })
  assert.equal(bucket.listCalls, 0)

  releaseGate()
  assert.deepEqual(await firstWorker, { status: 'complete', removedCount: 1 })
  assert.equal(authCalls, 1)
})

test('an interrupted invocation resumes after a committed batch and expired lease', async () => {
  const bucket = new MockBucket()
  for (let index = 0; index < 101; index += 1) {
    bucket.objects.add(`${userId}/flat-${String(index).padStart(3, '0')}.webp`)
  }
  bucket.objects.add(`${otherUserId}/keep.webp`)
  const backend = makeDeletionState()
  const initialToken = nextLeaseToken()
  const claim = await backend.begin(userId, initialToken)
  assert.equal(claim.data.acquired, true)
  await backend.advance(userId, initialToken, userId)
  await bucket.remove([...bucket.objects]
    .filter((path) => path.startsWith(`${userId}/`))
    .sort()
    .slice(0, 100))
  backend.expireLease()

  await runUntilComplete(bucket, backend, async () => {
    assert.deepEqual([...bucket.objects], [`${otherUserId}/keep.webp`])
    return { error: null }
  })
  assert.equal(backend.state.blocked, true)
})

test('Auth deletion failure releases the lease but retains the tombstone for retry', async () => {
  const bucket = new MockBucket()
  bucket.objects.add(`${userId}/one.webp`)
  const backend = makeDeletionState()
  let authCalls = 0

  await assert.rejects(
    runDeletion(bucket, backend, async () => {
      authCalls += 1
      return { error: { message: 'synthetic Auth failure' } }
    }),
    /Auth user deletion failed/,
  )
  assert.equal(bucket.objects.size, 0)
  assert.equal(backend.state.blocked, true)
  assert.equal(backend.state.leaseToken, null)

  await runUntilComplete(bucket, backend, async () => {
    authCalls += 1
    return { error: null }
  })
  assert.equal(authCalls, 2)
})

test('a concurrent prior Auth deletion is idempotent after empty-prefix verification', async () => {
  const bucket = new MockBucket()
  const backend = makeDeletionState()

  const result = await runDeletion(bucket, backend, async () => ({
    error: { message: 'User not found', code: 'user_not_found' },
  }))

  assert.equal(result.status, 'complete')
  assert.equal(bucket.objects.size, 0)
  assert.equal(backend.state.blocked, true)
})

test('Auth deletion only follows final empty-prefix verification', async () => {
  const bucket = new MockBucket()
  const backend = makeDeletionState()
  let rootListings = 0
  const originalList = bucket.list.bind(bucket)
  bucket.list = async (folder, options) => {
    const response = await originalList(folder, options)
    if (folder === userId) {
      rootListings += 1
      if (rootListings === 2) {
        bucket.objects.add(`${userId}/appeared-during-verification.webp`)
        return originalList(folder, options)
      }
    }
    return response
  }

  await runUntilComplete(bucket, backend, async () => {
    assert.equal(bucket.objects.size, 0)
    return { error: null }
  })
  assert.ok(rootListings >= 3)
})

test('empty prefixes complete; invalid IDs never establish a tombstone', async () => {
  const bucket = new MockBucket()
  bucket.objects.add(`${otherUserId}/keep.webp`)
  const backend = makeDeletionState()
  let authCalls = 0

  assert.deepEqual(await runDeletion(bucket, backend, async () => {
    authCalls += 1
    return { error: null }
  }), { status: 'complete', removedCount: 0 })
  assert.equal(authCalls, 1)
  assert.deepEqual([...bucket.objects], [`${otherUserId}/keep.webp`])

  let beginCalls = 0
  await assert.rejects(
    deleteAccountAfterStorageCleanup(
      bucket,
      'not-a-uuid',
      nextLeaseToken(),
      async () => { beginCalls += 1; return { data: null, error: null } },
      backend.advance,
      backend.release,
      async () => ({ error: null }),
    ),
    /valid UUID/,
  )
  assert.equal(beginCalls, 0)
})

test('a failed tombstone claim prevents Storage access and Auth deletion', async () => {
  const bucket = new MockBucket()
  bucket.objects.add(`${userId}/keep.webp`)
  let authCalls = 0

  await assert.rejects(
    deleteAccountAfterStorageCleanup(
      bucket,
      userId,
      nextLeaseToken(),
      async () => ({ data: null, error: { message: 'synthetic claim failure' } }),
      async () => ({ data: true, error: null }),
      async () => ({ data: true, error: null }),
      async () => {
        authCalls += 1
        return { error: null }
      },
    ),
    /Could not establish Storage deletion/,
  )

  assert.equal(bucket.listCalls, 0)
  assert.equal(bucket.removeCalls, 0)
  assert.equal(bucket.objects.size, 1)
  assert.equal(authCalls, 0)
})
