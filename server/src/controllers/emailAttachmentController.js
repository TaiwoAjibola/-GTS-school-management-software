import { query } from '../db/pool.js'
import { httpError } from '../utils/httpError.js'
import { uploadEmailAsset, deleteEmailAsset, fetchEmailAssetBuffer } from '../services/emailAssetStorage.js'

const ALLOWED_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
]

export const listAttachments = async (req, res, next) => {
  try {
    const result = await query(
      'SELECT * FROM email_process_attachments WHERE process_id = $1 ORDER BY sort_order, id',
      [req.params.id]
    )
    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}

export const addAttachment = async (req, res, next) => {
  try {
    if (!req.file) throw httpError(400, 'No file provided')
    if (req.file.mimetype && !ALLOWED_TYPES.includes(req.file.mimetype)) {
      throw httpError(400, 'Unsupported file type. Upload PDF, Word, Excel, CSV, TXT, PNG or JPG.')
    }
    const processId = Number(req.params.id)
    const process = await query('SELECT id FROM email_processes WHERE id = $1', [processId])
    if (!process.rows.length) throw httpError(404, 'Email template not found')

    const uploaded = await uploadEmailAsset(req.file, `process-${processId}`)
    const result = await query(
      `INSERT INTO email_process_attachments
         (process_id, filename, storage_path, public_url, mime_type, size_bytes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        processId,
        req.file.originalname,
        uploaded.path,
        uploaded.url,
        req.file.mimetype || 'application/octet-stream',
        req.file.size,
        req.user.userId,
      ]
    )
    res.status(201).json(result.rows[0])
  } catch (error) {
    next(error)
  }
}

export const removeAttachment = async (req, res, next) => {
  try {
    const result = await query(
      'SELECT * FROM email_process_attachments WHERE id = $1 AND process_id = $2',
      [req.params.attachmentId, req.params.id]
    )
    if (!result.rows.length) throw httpError(404, 'Attachment not found')
    if (result.rows[0].storage_path) await deleteEmailAsset(result.rows[0].storage_path)
    await query('DELETE FROM email_process_attachments WHERE id = $1', [req.params.attachmentId])
    res.json({ message: 'Attachment removed' })
  } catch (error) {
    next(error)
  }
}

/**
 * Load all attachments configured on a process as mail-ready buffers.
 * Called once per send job and shared by every recipient.
 */
export const loadAttachmentBuffers = async (processId) => {
  if (!processId) return []
  const result = await query(
    'SELECT * FROM email_process_attachments WHERE process_id = $1 ORDER BY sort_order, id',
    [processId]
  )
  const attachments = []
  for (const row of result.rows) {
    try {
      const content = await fetchEmailAssetBuffer(row.storage_path || row.public_url)
      if (content) {
        attachments.push({
          filename: row.filename,
          content,
          contentType: row.mime_type || 'application/octet-stream',
        })
      }
    } catch (error) {
      console.error(`[emailAttachments] Could not load ${row.filename}: ${error.message}`)
    }
  }
  return attachments
}
