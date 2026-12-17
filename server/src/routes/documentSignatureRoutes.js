import { Router } from 'express'
import { listSignatures, saveSignature, deleteSignature } from '../controllers/documentSignatureController.js'
import { authenticate, authorize } from '../middleware/auth.js'
import { upload } from '../middleware/upload.js'

const router = Router()

router.use(authenticate)
router.get('/', authorize('admin', 'lecturer'), listSignatures)
router.post('/', authorize('admin'), upload.single('image'), saveSignature)
router.delete('/:id', authorize('admin'), deleteSignature)

export default router
