interface StorageEntry {
  name: string
  id: string | null
  metadata: unknown
}

interface StorageBucket {
  list(
    path: string,
    options: { limit: number; offset: number; sortBy: { column: 'name'; order: 'asc' } },
  ): Promise<{ data: StorageEntry[] | null; error: { message: string } | null }>
  remove(paths: string[]): Promise<{ data: unknown[] | null; error: { message: string } | null }>
}

interface DeletionClaim {
  acquired: boolean
  cursor_path: string
  retry_after_ms: number
}

type BeginStorageDeletion = (
  userId: string,
  leaseToken: string,
) => Promise<{ data: unknown; error: { message: string } | null }>
type AdvanceStorageDeletion = (
  userId: string,
  leaseToken: string,
  cursorPath: string,
) => Promise<{ data: boolean | null; error: { message: string } | null }>
type ReleaseStorageDeletion = (
  userId: string,
  leaseToken: string,
) => Promise<{ data: boolean | null; error: { message: string } | null }>
type DeleteUser = (
  userId: string,
) => Promise<{ error: { message: string; code?: string } | null }>

export type AccountDeletionProgress = {
  status: 'pending' | 'complete'
  removedCount: number
  retryAfterMs?: number
}

const PROFILE_BUCKET_PAGE_SIZE = 100
const MAX_STORAGE_OPERATIONS_PER_INVOCATION = 12

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function validateUserId(userId: string) {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(userId)) {
    throw new Error('Authenticated user ID is not a valid UUID.')
  }
}

function isUserPrefixPath(path: string, userId: string): boolean {
  if (path === userId) return true
  if (!path.startsWith(`${userId}/`)) return false

  return path.slice(userId.length + 1).split('/').every((segment) =>
    segment.length > 0
    && segment !== '.'
    && segment !== '..'
    && !segment.includes('\\'))
}

function parseClaim(value: unknown, userId: string): DeletionClaim {
  if (
    !isRecord(value)
    || typeof value.acquired !== 'boolean'
    || typeof value.cursor_path !== 'string'
    || typeof value.retry_after_ms !== 'number'
    || !Number.isFinite(value.retry_after_ms)
    || value.retry_after_ms < 0
  ) {
    throw new Error('Storage deletion claim returned an unexpected response.')
  }
  if (!isUserPrefixPath(value.cursor_path, userId)) {
    throw new Error('Storage deletion cursor escaped the authenticated user prefix.')
  }
  return {
    acquired: value.acquired,
    cursor_path: value.cursor_path,
    retry_after_ms: value.retry_after_ms,
  }
}

function getParentFolder(path: string, userId: string): string {
  if (!isUserPrefixPath(path, userId) || path === userId) {
    throw new Error('Storage cleanup cannot ascend outside the authenticated user prefix.')
  }
  const parentSeparator = path.lastIndexOf('/')
  const parent = path.slice(0, parentSeparator)
  if (!isUserPrefixPath(parent, userId)) {
    throw new Error('Storage cleanup cannot ascend outside the authenticated user prefix.')
  }
  return parent
}

export async function deleteAccountAfterStorageCleanup(
  bucket: StorageBucket,
  userId: string,
  leaseToken: string,
  beginStorageDeletion: BeginStorageDeletion,
  advanceStorageDeletion: AdvanceStorageDeletion,
  releaseStorageDeletion: ReleaseStorageDeletion,
  deleteUser: DeleteUser,
): Promise<AccountDeletionProgress> {
  validateUserId(userId)
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(leaseToken)) {
    throw new Error('Storage deletion lease token is invalid.')
  }

  const { data: claimData, error: claimError } = await beginStorageDeletion(userId, leaseToken)
  if (claimError) throw new Error(`Could not establish Storage deletion: ${claimError.message}`)

  const claim = parseClaim(claimData, userId)
  if (!claim.acquired) {
    return { status: 'pending', removedCount: 0, retryAfterMs: claim.retry_after_ms }
  }

  let cursorPath = claim.cursor_path
  let storageOperations = 0
  let removedCount = 0
  let previousRemovedPage = ''
  let lastCompletedFolder = ''

  const releaseLease = async () => {
    const { error } = await releaseStorageDeletion(userId, leaseToken)
    if (error) throw new Error(`Could not release Storage deletion lease: ${error.message}`)
  }

  try {
    while (storageOperations < MAX_STORAGE_OPERATIONS_PER_INVOCATION) {
      const { data: leaseValid, error: leaseError } = await advanceStorageDeletion(
        userId,
        leaseToken,
        cursorPath,
      )
      if (leaseError) throw new Error(`Could not renew Storage deletion lease: ${leaseError.message}`)
      if (leaseValid !== true) return { status: 'pending', removedCount, retryAfterMs: 1000 }

      const { data, error } = await bucket.list(cursorPath, {
        limit: PROFILE_BUCKET_PAGE_SIZE,
        offset: 0,
        sortBy: { column: 'name', order: 'asc' },
      })
      storageOperations += 1
      if (error) throw new Error(`Storage listing failed: ${error.message}`)
      if (!Array.isArray(data) || data.length > PROFILE_BUCKET_PAGE_SIZE) {
        throw new Error('Storage listing returned an unexpected response.')
      }

      const filePaths: string[] = []
      let firstChildFolder: string | null = null
      const seenNames = new Set<string>()

      for (const rawEntry of data) {
        if (!isRecord(rawEntry)) throw new Error('Storage listing returned an invalid entry.')
        const { name, id, metadata } = rawEntry
        if (
          typeof name !== 'string'
          || !name
          || name === '.'
          || name === '..'
          || name.includes('/')
          || name.includes('\\')
          || seenNames.has(name)
        ) {
          throw new Error('Storage listing returned an invalid or repeated path segment.')
        }
        seenNames.add(name)

        const path = `${cursorPath}/${name}`
        if (!path.startsWith(`${userId}/`)) {
          throw new Error('Storage listing escaped the authenticated user prefix.')
        }

        if (id === null && metadata === null) {
          if (firstChildFolder === null) firstChildFolder = path
        } else if (typeof id === 'string' && id.length > 0) {
          filePaths.push(path)
        } else {
          throw new Error('Storage listing returned an unexpected entry type.')
        }
      }

      if (filePaths.length) {
        const filePage = filePaths.join('\0')
        if (filePage === previousRemovedPage) {
          throw new Error('Storage listing did not reflect the previous successful removal.')
        }
        if (storageOperations >= MAX_STORAGE_OPERATIONS_PER_INVOCATION) {
          await releaseLease()
          return { status: 'pending', removedCount, retryAfterMs: 250 }
        }

        const { data: removalLeaseValid, error: removalLeaseError } = await advanceStorageDeletion(
          userId,
          leaseToken,
          cursorPath,
        )
        if (removalLeaseError) {
          throw new Error(`Could not renew Storage deletion lease: ${removalLeaseError.message}`)
        }
        if (removalLeaseValid !== true) {
          return { status: 'pending', removedCount, retryAfterMs: 1000 }
        }

        const { error: removalError } = await bucket.remove(filePaths)
        storageOperations += 1
        if (removalError) throw new Error(`Storage removal failed: ${removalError.message}`)
        removedCount += filePaths.length
        previousRemovedPage = filePage
        continue
      }

      previousRemovedPage = ''
      if (firstChildFolder !== null) {
        if (firstChildFolder === lastCompletedFolder) {
          throw new Error('Storage listing returned a folder after cleanup had emptied it.')
        }
        lastCompletedFolder = ''
        const { data: cursorSaved, error: cursorError } = await advanceStorageDeletion(
          userId,
          leaseToken,
          firstChildFolder,
        )
        if (cursorError) throw new Error(`Could not save Storage deletion progress: ${cursorError.message}`)
        if (cursorSaved !== true) return { status: 'pending', removedCount, retryAfterMs: 1000 }
        cursorPath = firstChildFolder
        continue
      }

      if (cursorPath !== userId) {
        const parentPath = getParentFolder(cursorPath, userId)
        lastCompletedFolder = cursorPath
        const { data: cursorSaved, error: cursorError } = await advanceStorageDeletion(
          userId,
          leaseToken,
          parentPath,
        )
        if (cursorError) throw new Error(`Could not save Storage deletion progress: ${cursorError.message}`)
        if (cursorSaved !== true) return { status: 'pending', removedCount, retryAfterMs: 1000 }
        cursorPath = parentPath
        continue
      }

      if (storageOperations >= MAX_STORAGE_OPERATIONS_PER_INVOCATION) {
        await releaseLease()
        return { status: 'pending', removedCount, retryAfterMs: 250 }
      }

      const { data: verificationData, error: verificationError } = await bucket.list(userId, {
        limit: 1,
        offset: 0,
        sortBy: { column: 'name', order: 'asc' },
      })
      storageOperations += 1
      if (verificationError) throw new Error(`Storage verification failed: ${verificationError.message}`)
      if (!Array.isArray(verificationData) || verificationData.length > 1) {
        throw new Error('Storage verification returned an unexpected response.')
      }
      if (verificationData.length) continue

      const { data: finalLeaseValid, error: finalLeaseError } = await advanceStorageDeletion(
        userId,
        leaseToken,
        userId,
      )
      if (finalLeaseError) throw new Error(`Could not renew Storage deletion lease: ${finalLeaseError.message}`)
      if (finalLeaseValid !== true) return { status: 'pending', removedCount, retryAfterMs: 1000 }

      const { error: deleteError } = await deleteUser(userId)
      if (deleteError && deleteError.code !== 'user_not_found') {
        throw new Error(`Auth user deletion failed: ${deleteError.message}`)
      }
      return { status: 'complete', removedCount }
    }

    await releaseLease()
    return { status: 'pending', removedCount, retryAfterMs: 250 }
  } catch (cause) {
    try {
      await releaseLease()
    } catch (releaseCause) {
      const originalMessage = cause instanceof Error ? cause.message : 'Unknown cleanup failure.'
      const releaseMessage = releaseCause instanceof Error ? releaseCause.message : 'Unknown lease-release failure.'
      throw new Error(`${originalMessage} ${releaseMessage}`)
    }
    throw cause
  }
}
