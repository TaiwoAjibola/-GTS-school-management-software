import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { supabase, ensureBucketExists } from './supabaseClient.js'
import { httpError } from '../utils/httpError.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const EMAIL_ASSET_BUCKET = 'email-assets'
const UPLOADS_DIR = path.join(__dirname, '..', '..', 'uploads')

const safeExt = (name) => {
  const ext = path.extname(name || '').toLowerCase()
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : ''
}

/**
 * Upload a document/signature to the shared Supabase email-assets bucket.
 * Returns { path, url } where path is the storage path (for later deletion)
 * and url is the public URL.
 */
export const uploadEmailAsset = async (file, prefix = 'attachment') => {
  if (!file?.buffer) throw httpError(400, 'No file provided')
  if (!supabase) throw httpError(501, 'Supabase Storage is not configured (set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY).')

  await ensureBucketExists(EMAIL_ASSET_BUCKET)
  const fileName = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${safeExt(file.originalname)}`
  const { data, error } = await supabase.storage
    .from(EMAIL_ASSET_BUCKET)
    .upload(fileName, file.buffer, {
      contentType: file.mimetype || 'application/octet-stream',
      cacheControl: '3600',
      upsert: true,
    })
  if (error) throw httpError(500, `Upload failed: ${error.message}`)

  const { data: publicData } = supabase.storage.from(EMAIL_ASSET_BUCKET).getPublicUrl(data.path)
  return { path: data.path, url: publicData?.publicUrl || null }
}

export const deleteEmailAsset = async (storagePath) => {
  if (!supabase || !storagePath || storagePath.startsWith('/uploads/')) return
  try {
    await supabase.storage.from(EMAIL_ASSET_BUCKET).remove([storagePath])
  } catch {
    // best-effort cleanup
  }
}

/**
 * Resolve a stored email asset to a Buffer for pdfkit / mail attachments.
 * Handles public URLs, Supabase storage paths and local /uploads paths
 * (used by the seeded signature images).
 */
export const fetchEmailAssetBuffer = async (urlOrPath) => {
  if (!urlOrPath) return null

  if (urlOrPath.startsWith('/uploads/')) {
    const rel = path.normalize(urlOrPath.replace(/^\/+/, ''))
    const full = path.join(UPLOADS_DIR, rel.replace(/^uploads\//, ''))
    if (!full.startsWith(UPLOADS_DIR)) throw new Error('Invalid asset path')
    return await readFile(full)
  }

  let url = urlOrPath
  if (!/^https?:\/\//i.test(url) && supabase) {
    const { data } = supabase.storage.from(EMAIL_ASSET_BUCKET).getPublicUrl(url)
    url = data?.publicUrl
  }
  if (!url || !/^https?:\/\//i.test(url)) throw new Error(`Unresolvable asset path: ${urlOrPath}`)

  const res = await fetch(url)
  if (!res.ok) throw new Error(`Failed to fetch asset: ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}
