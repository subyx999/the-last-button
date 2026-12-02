import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.118.0'
import { deleteAccountAfterStorageCleanup } from './storage-cleanup.ts'

const PROFILE_BUCKET = 'profile-media'
const DEFAULT_ALLOWED_ORIGINS = [
  'https://the-last-button.vercel.app',
  'http://localhost:5173',
]

function jsonResponse(body: Record<string, string>, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (request: Request) => {
  const configuredOrigins = Deno.env.get('DELETE_ACCOUNT_ALLOWED_ORIGIN')
  const allowedOrigins = configuredOrigins
    ? configuredOrigins.split(',').map((origin) => origin.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS
  const requestOrigin = request.headers.get('Origin')
  const allowedOrigin = requestOrigin && allowedOrigins.includes(requestOrigin)
  const corsHeaders = allowedOrigin
    ? {
      'Access-Control-Allow-Origin': requestOrigin,
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Vary': 'Origin',
    }
    : {
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    }

  if (request.method === 'OPTIONS') {
    if (requestOrigin && !allowedOrigin) {
      return jsonResponse({ error: 'Origin is not allowed.' }, 403, corsHeaders)
    }
    return new Response('ok', { headers: corsHeaders })
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, corsHeaders)
  }

  const authorization = request.headers.get('Authorization')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')

  if (!authorization?.startsWith('Bearer ') || !serviceRoleKey || !supabaseUrl) {
    return jsonResponse({ error: 'Account deletion is not configured.' }, 401, corsHeaders)
  }

  const accessToken = authorization.slice('Bearer '.length)
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const { data: { user }, error: userError } = await adminClient.auth.getUser(accessToken)
  if (userError || !user) {
    return jsonResponse({ error: 'A valid signed-in session is required.' }, 401, corsHeaders)
  }

  const storageBucket = adminClient.storage.from(PROFILE_BUCKET)
  const bucket = {
    list: (path: string, options: { limit: number; offset: number; sortBy: { column: 'name'; order: 'asc' } }) =>
      storageBucket.list(path, options),
    remove: (paths: string[]) => storageBucket.remove(paths),
  }
  try {
    const result = await deleteAccountAfterStorageCleanup(
      bucket,
      user.id,
      crypto.randomUUID(),
      (userId, leaseToken) => adminClient.rpc('begin_account_storage_deletion', {
        target_user_id: userId,
        target_lease_token: leaseToken,
      }),
      (userId, leaseToken, cursorPath) => adminClient.rpc('advance_account_storage_deletion', {
        target_user_id: userId,
        target_lease_token: leaseToken,
        next_cursor_path: cursorPath,
      }),
      (userId, leaseToken) => adminClient.rpc('release_account_storage_deletion', {
        target_user_id: userId,
        target_lease_token: leaseToken,
      }),
      (userId) => adminClient.auth.admin.deleteUser(userId),
    )
    if (result.status === 'pending') {
      return jsonResponse(
        {
          status: result.status,
          message: 'Account deletion is still in progress.',
          retryAfterMs: String(result.retryAfterMs ?? 1000),
        },
        202,
        corsHeaders,
      )
    }
    return jsonResponse(
      { status: result.status, message: result.removedCount ? 'Account and profile files deleted.' : 'Account deleted.' },
      200,
      corsHeaders,
    )
  } catch (cause) {
    console.error('Account deletion could not complete.', cause)
    return jsonResponse({ error: 'Could not delete this account and its profile files. Please try again.' }, 500, corsHeaders)
  }
})
