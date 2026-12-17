import { query } from '../db/pool.js'
import { httpError } from '../utils/httpError.js'
import { uploadEmailAsset, deleteEmailAsset } from '../services/emailAssetStorage.js'

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

export const listSignatures = async (req, res, next) => {
  try {
    const result = await query(
      'SELECT * FROM document_signatures ORDER BY sort_order, id'
    )
    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}

/** Used by document generators (e.g. the admission letter PDF). */
export const fetchActiveSignatures = async () => {
  const result = await query(
    'SELECT * FROM document_signatures WHERE is_active = TRUE ORDER BY sort_order, id'
  )
  return result.rows
}

export const saveSignature = async (req, res, next) => {
  try {
    const { role_key, signatory_name, title, remove_image, is_active } = req.body || {}
    const key = String(role_key || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')
    if (!key) throw httpError(400, 'role_key is required')
    if (!String(signatory_name || '').trim() || !String(title || '').trim()) {
      throw httpError(400, 'Name and title are required')
    }
    if (req.file && !ALLOWED_IMAGE_TYPES.includes(req.file.mimetype)) {
      throw httpError(400, 'Signature image must be a PNG, JPG, WebP or GIF')
    }

    const existing = (await query('SELECT * FROM document_signatures WHERE role_key = $1', [key])).rows[0]
    let imageUrl = existing?.image_url || null
    let storagePath = existing?.storage_path || null

    if (req.file) {
      const uploaded = await uploadEmailAsset(req.file, `signature-${key}`)
      imageUrl = uploaded.url
      storagePath = uploaded.path
      if (existing?.storage_path) await deleteEmailAsset(existing.storage_path)
    }
    if (remove_image === true || String(remove_image) === 'true') {
      if (storagePath) await deleteEmailAsset(storagePath)
      imageUrl = null
      storagePath = null
    }

    const active = is_active === undefined || is_active === null
      ? (existing?.is_active ?? true)
      : is_active === true || String(is_active) === 'true'

    const result = await query(
      `INSERT INTO document_signatures
         (role_key, signatory_name, title, image_url, storage_path, is_active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (role_key) DO UPDATE SET
         signatory_name = EXCLUDED.signatory_name,
         title = EXCLUDED.title,
         image_url = EXCLUDED.image_url,
         storage_path = EXCLUDED.storage_path,
         is_active = EXCLUDED.is_active,
         updated_at = NOW()
       RETURNING *`,
      [key, String(signatory_name).trim(), String(title).trim(), imageUrl, storagePath, active, req.user.userId]
    )
    res.json(result.rows[0])
  } catch (error) {
    next(error)
  }
}

export const deleteSignature = async (req, res, next) => {
  try {
    const existing = (await query('SELECT * FROM document_signatures WHERE id = $1', [req.params.id])).rows[0]
    if (!existing) throw httpError(404, 'Signature not found')
    if (existing.storage_path) await deleteEmailAsset(existing.storage_path)
    await query('DELETE FROM document_signatures WHERE id = $1', [req.params.id])
    res.json({ message: 'Signature deleted' })
  } catch (error) {
    next(error)
  }
}
