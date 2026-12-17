import { Router } from 'express'
import {
  listProcesses,
  getProcess,
  createProcess,
  updateProcess,
  deleteProcess,
  duplicateProcess,
  createAdmissionProcess,
  sendAdmissionLetter,
  previewAdmissionLetter,
  previewProcess,
  previewWithStudent,
  sendTemplate,
  getSendStatus,
  diagnoseSmtp,
  listGlobalVariables,
  listVariableCategories,
  listCommunicationLog,
} from '../controllers/emailProcessController.js'
import { authenticate, authorize } from '../middleware/auth.js'
import { upload } from '../middleware/upload.js'
import { listAttachments, addAttachment, removeAttachment } from '../controllers/emailAttachmentController.js'

const router = Router()

router.use(authenticate)

// Diagnostics - must be before :id (otherwise :id swallows it)
router.get('/diagnose-smtp', authorize('admin'), diagnoseSmtp)

// Template CRUD
router.get('/', authorize('admin', 'lecturer'), listProcesses)
router.post('/', authorize('admin'), createProcess)
router.get('/:id', authorize('admin', 'lecturer'), getProcess)
router.patch('/:id', authorize('admin'), updateProcess)
router.delete('/:id', authorize('admin'), deleteProcess)

// Duplicate
router.post('/:id/duplicate', authorize('admin'), duplicateProcess)

// Documents attached to a template (sent with every email from it)
router.get('/:id/attachments', authorize('admin', 'lecturer'), listAttachments)
router.post('/:id/attachments', authorize('admin'), upload.single('file'), addAttachment)
router.delete('/:id/attachments/:attachmentId', authorize('admin'), removeAttachment)

// Admission letters
router.post('/admission', authorize('admin'), createAdmissionProcess)
router.get('/admission/:studentId/preview.pdf', authorize('admin', 'lecturer'), previewAdmissionLetter)
router.post('/admission/:studentId/send', authorize('admin'), sendAdmissionLetter)

// Preview & send
router.get('/:id/preview', authorize('admin', 'lecturer'), previewProcess)
router.get('/:id/preview/:studentId', authorize('admin', 'lecturer'), previewWithStudent)
router.post('/:id/send', authorize('admin'), sendTemplate)
router.get('/send-status/:jobId', authorize('admin', 'lecturer'), getSendStatus)

// Global variable library
router.get('/variables/all', authorize('admin', 'lecturer'), listGlobalVariables)
router.get('/variables/categories', authorize('admin', 'lecturer'), listVariableCategories)

// Communication log
router.get('/log/all', authorize('admin'), listCommunicationLog)

export default router
