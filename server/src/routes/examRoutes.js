import { Router } from 'express'
import {
  createExam,
  deleteExam,
  getExamEligibleStudents,
  getExamEligibleStudentsByBatch,
  getStudentExams,
  listExamsByCourse,
  sendExam,
  getPublicQuiz,
  unlockPublicQuiz,
  savePublicExamDraft,
  submitPublicQuiz,
  startPublicExam,
  listExamSubmissions,
  sendExamResults,
  submitStudentExam,
  getStudentExamTake,
  startStudentExamTake,
  saveStudentExamDraft,
  submitStudentExamTake,
  markSubmission,
  publishExamResults,
  listMarkingExams,
  setExamResultsRelease,
  getExamById,
  updateExam,
} from '../controllers/examController.js'
import { downloadExamTemplate, uploadExamTemplate } from '../controllers/examTemplateController.js'
import { authenticate, authorize } from '../middleware/auth.js'
import { upload } from '../middleware/upload.js'

const router = Router()

// Public MCQ/Essay take flow (no auth — access code identifies the student)
router.get('/public/:token', getPublicQuiz)
router.post('/public/:token/unlock', unlockPublicQuiz)
router.post('/public/:token/start', startPublicExam)
router.post('/public/:token/save-draft', savePublicExamDraft)
router.post('/public/:token/submit', submitPublicQuiz)

router.use(authenticate)
router.get('/templates/:type/download', authorize('lecturer', 'admin'), downloadExamTemplate)
router.post('/templates/:type/upload', authorize('lecturer', 'admin'), upload.single('file'), uploadExamTemplate)
router.get('/eligible/:courseId', authorize('lecturer', 'admin'), getExamEligibleStudents)
router.get('/eligible/batch/:batchId', authorize('lecturer', 'admin'), getExamEligibleStudentsByBatch)
router.get('/course/:courseId', authorize('lecturer', 'admin'), listExamsByCourse)
router.get('/my', authorize('student'), getStudentExams)
router.get('/marking', authorize('lecturer', 'admin'), listMarkingExams)
router.get('/:examId', authorize('lecturer', 'admin'), getExamById)
router.patch('/:examId', authorize('lecturer', 'admin'), updateExam)
router.get('/:examId/take', authorize('student'), getStudentExamTake)
router.post('/:examId/start', authorize('student'), startStudentExamTake)
router.post('/:examId/save-draft', authorize('student'), saveStudentExamDraft)
router.post('/:examId/submit', authorize('student'), submitStudentExamTake)
router.get('/:examId/submissions', authorize('lecturer', 'admin'), listExamSubmissions)
router.post('/:examId/send-results', authorize('lecturer', 'admin'), sendExamResults)
router.post('/', authorize('lecturer', 'admin'), createExam)
router.post('/:examId/send', authorize('lecturer', 'admin'), sendExam)
router.delete('/:examId', authorize('lecturer', 'admin'), deleteExam)
router.post('/:examId/student-submit', authenticate, authorize('student'), submitStudentExam)
router.patch('/:id/submissions/:submissionId/mark', authorize('lecturer', 'admin'), markSubmission)
router.patch('/:examId/results-release', authorize('lecturer', 'admin'), setExamResultsRelease)
router.post('/:id/publish-results', authorize('lecturer', 'admin'), publishExamResults)

export default router
