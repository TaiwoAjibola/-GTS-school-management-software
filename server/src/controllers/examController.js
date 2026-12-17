import { randomBytes } from 'node:crypto'
import { pool, query } from '../db/pool.js'
import { httpError } from '../utils/httpError.js'
import {
  getEligibleStudentsForCourse,
  getEligibleStudentsForBatch,
} from '../services/eligibilityService.js'
import { sendExamEmail, sendMcqResultEmail } from '../services/emailService.js'
import { env } from '../config/env.js'

const generateAccessCode = () =>
  randomBytes(5).toString('base64url').toUpperCase().slice(0, 8)

const generatePublicToken = () => randomBytes(18).toString('base64url')

const quizTakeUrl = (token) => `${env.clientUrl.replace(/\/$/, '')}/quiz/${token}`

const normalizeMcqOptions = (options) => {
  if (!Array.isArray(options)) return []
  return options
    .map((opt, i) => {
      if (typeof opt === 'string') {
        const label = opt.trim()
        if (!label) return null
        return { key: String.fromCharCode(65 + i), label }
      }
      const label = String(opt?.label || opt?.text || '').trim()
      if (!label) return null
      const key = String(opt?.key || String.fromCharCode(65 + i)).toUpperCase().slice(0, 8)
      return { key, label }
    })
    .filter(Boolean)
}

// Validate an exam question payload (as sent by the create/update forms).
// Returns { questions } with the valid questions, or { error }.
const validateExamQuestionPayload = (type, qs) => {
  const questions = Array.isArray(qs) ? qs : []
  if (type === 'mcq') {
    const valid = questions.filter((q) => {
      const text = String(q?.text || q?.questionText || '').trim()
      const opts = normalizeMcqOptions(q?.options)
      const correct = String(q?.correctAnswer || q?.correct_answer || '').toUpperCase()
      return text && opts.length >= 2 && opts.some((o) => o.key === correct)
    })
    if (!valid.length) return { error: 'MCQ exams need at least one question with 2+ options and a correct answer' }
    return { questions: valid }
  }
  if (type === 'essay') {
    const valid = questions.filter((q) => String(q?.text || q?.questionText || '').trim())
    if (!valid.length) return { error: 'Add at least one exam question' }
    return { questions: valid }
  }
  return { questions: [] }
}

export const getExamById = async (id) => {
  const examResult = await query('SELECT * FROM exams WHERE id = $1', [id])
  if (!examResult.rows.length) return null

  const exam = examResult.rows[0]
  const questionsResult = await query(
    'SELECT * FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC',
    [exam.id]
  )
  const deliveryResult = await query(
    `SELECT COUNT(*)::int AS count FROM exam_deliveries WHERE exam_id = $1`,
    [exam.id]
  )
  const submissionResult = await query(
    `SELECT COUNT(*)::int AS count FROM exam_submissions WHERE exam_id = $1`,
    [exam.id]
  ).catch(() => ({ rows: [{ count: 0 }] }))

  const takeUrl = exam.exam_type === 'mcq' && exam.public_token
    ? quizTakeUrl(exam.public_token)
    : null

  return {
    ...exam,
    questions: questionsResult.rows,
    delivery_count: deliveryResult.rows[0].count,
    submission_count: submissionResult.rows[0]?.count || 0,
    take_url: takeUrl,
  }
}

export const createExam = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const { courseId, batchId, planId, title, description, dueDate, questions, examType } = req.body

    if (!courseId || !title) {
      throw httpError(400, 'courseId and title are required')
    }

    const type = ['mcq', 'paper'].includes(examType) ? examType : 'essay'
    const qs = Array.isArray(questions) ? questions : []

    if (type === 'mcq') {
      const valid = qs.filter((q) => {
        const text = String(q?.text || q?.questionText || '').trim()
        const opts = normalizeMcqOptions(q?.options)
        const correct = String(q?.correctAnswer || q?.correct_answer || '').toUpperCase()
        return text && opts.length >= 2 && opts.some((o) => o.key === correct)
      })
      if (!valid.length) {
        throw httpError(400, 'MCQ exams need at least one question with 2+ options and a correct answer')
      }
    } else if (type === 'essay' && !qs.some((q) => String(q?.text || q?.questionText || '').trim())) {
      throw httpError(400, 'Add at least one exam question for essay exams')
    }
    // 'paper' exams need no pre-set questions — students write one formatted paper in the LMS

    // Timer: MCQ/Essay exams can specify a duration in minutes (paper not timed here)
    const parsedDuration = Number(req.body.durationMinutes)
    const durationMinutes =
      (type === 'mcq' || type === 'essay') && Number.isFinite(parsedDuration) && parsedDuration > 0
        ? Math.min(600, Math.round(parsedDuration))
        : null

    // Optional date when MCQ results become visible to students
    let resultsReleaseAt = null
    if (req.body.resultsReleaseAt) {
      const d = new Date(req.body.resultsReleaseAt)
      if (!Number.isNaN(d.getTime())) resultsReleaseAt = d.toISOString()
    }

    const courseResult = await client.query('SELECT id FROM courses WHERE id = $1', [courseId])
    if (!courseResult.rows.length) throw httpError(404, 'Course not found')

    await client.query('BEGIN')

    const publicToken = (type === 'mcq' || type === 'essay') ? generatePublicToken() : null

    const examResult = await client.query(
      `INSERT INTO exams (course_id, batch_id, plan_id, title, description, due_date, exam_type, duration_minutes, results_release_at, quiz_url, public_token, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        courseId,
        batchId || null,
        planId || null,
        title,
        description || null,
        dueDate || null,
        type,
        durationMinutes,
        resultsReleaseAt,
        null,
        publicToken,
        req.user.userId,
      ]
    )

    const exam = examResult.rows[0]

    for (let i = 0; i < qs.length; i++) {
      const q = qs[i]
      const text = String(q?.text || q?.questionText || '').trim()
      if (!text) continue

      if (type === 'mcq') {
        const opts = normalizeMcqOptions(q?.options)
        const correct = String(q?.correctAnswer || q?.correct_answer || '').toUpperCase()
        if (opts.length < 2 || !opts.some((o) => o.key === correct)) continue
        await client.query(
          `INSERT INTO exam_questions (exam_id, question_text, order_index, options, correct_answer)
           VALUES ($1, $2, $3, $4, $5)`,
          [exam.id, text, i, JSON.stringify(opts), correct]
        )
      } else {
        await client.query(
          `INSERT INTO exam_questions (exam_id, question_text, order_index)
           VALUES ($1, $2, $3)`,
          [exam.id, text, i]
        )
      }
    }

    await client.query('COMMIT')

    const created = await getExamById(exam.id)
    res.status(201).json(created)
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
}

// Update an existing exam: edit metadata and/or replace its preset
// questions (when `questions` is provided).
export const updateExam = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const examId = Number(req.params.examId)
    if (!examId) throw httpError(400, 'Valid examId is required')
    const { title, description, dueDate, batchId, planId, durationMinutes, resultsReleaseAt, questions } = req.body || {}

    const examResult = await client.query('SELECT * FROM exams WHERE id = $1', [examId])
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')
    const exam = examResult.rows[0]

    // Validate batchId against the exam's course
    if (batchId !== undefined && batchId) {
      const batchResult = await client.query('SELECT id, course_id FROM batches WHERE id = $1', [batchId])
      if (!batchResult.rows.length) throw httpError(404, 'Batch not found')
      if (Number(batchResult.rows[0].course_id) !== Number(exam.course_id)) throw httpError(400, 'Batch does not belong to this course')
    }

    // Question replacement (validated before any write)
    let questionPayload = null
    if (questions !== undefined) {
      const v = validateExamQuestionPayload(exam.exam_type, questions)
      if (v.error) throw httpError(400, v.error)
      questionPayload = v.questions
    }

    let durationValue = exam.duration_minutes
    if (durationMinutes !== undefined) {
      if (durationMinutes === null || durationMinutes === '') {
        durationValue = null
      } else {
        const n = Number(durationMinutes)
        if (!Number.isFinite(n) || n <= 0 || n > 600) throw httpError(400, 'Duration must be a number between 1 and 600')
        durationValue = Math.round(n)
      }
    }

    let releaseValue = exam.results_release_at
    if (resultsReleaseAt !== undefined) {
      if (!resultsReleaseAt) {
        releaseValue = null
      } else {
        const d = new Date(resultsReleaseAt)
        if (Number.isNaN(d.getTime())) throw httpError(400, 'Invalid resultsReleaseAt date')
        releaseValue = d.toISOString()
      }
    }

    await client.query('BEGIN')

    if (title !== undefined) {
      if (!String(title || '').trim()) throw httpError(400, 'Title is required')
      await client.query('UPDATE exams SET title = $1 WHERE id = $2', [String(title).trim(), examId])
    }
    if (description !== undefined) {
      await client.query('UPDATE exams SET description = $1 WHERE id = $2', [description ? String(description).trim() : null, examId])
    }
    if (dueDate !== undefined) {
      await client.query('UPDATE exams SET due_date = $1 WHERE id = $2', [dueDate || null, examId])
    }
    if (batchId !== undefined) {
      await client.query('UPDATE exams SET batch_id = $1 WHERE id = $2', [batchId || null, examId])
    }
    if (planId !== undefined) {
      await client.query('UPDATE exams SET plan_id = $1 WHERE id = $2', [planId || null, examId])
    }
    if (durationMinutes !== undefined) {
      await client.query('UPDATE exams SET duration_minutes = $1 WHERE id = $2', [durationValue, examId])
    }
    if (resultsReleaseAt !== undefined) {
      await client.query('UPDATE exams SET results_release_at = $1 WHERE id = $2', [releaseValue, examId])
    }
    if (questionPayload) {
      await client.query('DELETE FROM exam_questions WHERE exam_id = $1', [examId])
      for (let i = 0; i < questionPayload.length; i++) {
        const q = questionPayload[i]
        const text = String(q?.text || q?.questionText || '').trim()
        if (exam.exam_type === 'mcq') {
          const opts = normalizeMcqOptions(q?.options)
          const correct = String(q?.correctAnswer || q?.correct_answer || '').toUpperCase()
          await client.query(
            'INSERT INTO exam_questions (exam_id, question_text, order_index, options, correct_answer) VALUES ($1, $2, $3, $4, $5)',
            [examId, text, i, JSON.stringify(opts), correct]
          )
        } else {
          await client.query(
            'INSERT INTO exam_questions (exam_id, question_text, order_index) VALUES ($1, $2, $3)',
            [examId, text, i]
          )
        }
      }
    }
    await client.query('COMMIT')

    const updated = await getExamById(examId)
    res.json(updated)
  } catch (error) {
    try { await client.query('ROLLBACK') } catch {}
    next(error)
  } finally {
    client.release()
  }
}

export const listExamsByCourse = async (req, res, next) => {
  try {
    const courseId = Number(req.params.courseId)
    if (!courseId) throw httpError(400, 'Valid courseId is required')

    const result = await query(
      `SELECT ex.*,
              u.full_name AS created_by_name,
              b.name AS batch_name,
              p.name AS plan_name,
              p.year AS plan_year,
              (SELECT COUNT(*)::int FROM exam_questions eq WHERE eq.exam_id = ex.id) AS question_count,
              (SELECT COUNT(*)::int FROM exam_deliveries ed WHERE ed.exam_id = ex.id) AS delivery_count,
              (SELECT COUNT(*)::int FROM exam_submissions es WHERE es.exam_id = ex.id) AS submission_count
       FROM exams ex
       LEFT JOIN users u ON u.id = ex.created_by
       LEFT JOIN batches b ON b.id = ex.batch_id
       LEFT JOIN course_plans p ON p.id = ex.plan_id
       WHERE ex.course_id = $1
       ORDER BY ex.created_at DESC`,
      [courseId]
    )

    const rows = result.rows.map((ex) => ({
      ...ex,
      take_url: ['mcq','essay'].includes(ex.exam_type) && ex.public_token ? quizTakeUrl(ex.public_token) : null,
    }))

    res.json(rows)
  } catch (error) {
    next(error)
  }
}

export const getExamEligibleStudents = async (req, res, next) => {
  try {
    const courseId = Number(req.params.courseId)
    if (!courseId) throw httpError(400, 'Valid courseId is required')

    const students = await getEligibleStudentsForCourse(courseId)
    res.json(students)
  } catch (error) {
    next(error)
  }
}

export const getExamEligibleStudentsByBatch = async (req, res, next) => {
  try {
    const batchId = Number(req.params.batchId)
    if (!batchId) throw httpError(400, 'Valid batchId is required')

    const students = await getEligibleStudentsForBatch(batchId)
    res.json(students)
  } catch (error) {
    next(error)
  }
}

export const sendExam = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const examId = Number(req.params.examId)
    if (!examId) throw httpError(400, 'Valid examId is required')

    const { studentIds } = req.body

    const examResult = await client.query(
      `SELECT ex.*, c.title AS course_title
       FROM exams ex
       JOIN courses c ON c.id = ex.course_id
       WHERE ex.id = $1`,
      [examId]
    )
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')
    const exam = examResult.rows[0]

    // Ensure MCQ/essay exams have a public take token (email access-code link flow)
    if (['mcq', 'essay'].includes(exam.exam_type) && !exam.public_token) {
      const token = generatePublicToken()
      await client.query('UPDATE exams SET public_token = $1 WHERE id = $2', [token, examId])
      exam.public_token = token
    }

    const questionsResult = await client.query(
      'SELECT question_text FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC',
      [examId]
    )
    const questions = questionsResult.rows

    let students
    if (Array.isArray(studentIds) && studentIds.length) {
      const idList = studentIds.map(Number).filter(Boolean)
      if (!idList.length) throw httpError(400, 'No valid studentIds provided')
      const studentResult = await client.query(
        `SELECT s.id, u.full_name, u.email
         FROM students s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = ANY($1::int[])`,
        [idList]
      )
      students = studentResult.rows
    } else {
      students = exam.batch_id
        ? await getEligibleStudentsForBatch(exam.batch_id)
        : await getEligibleStudentsForCourse(exam.course_id)
    }

    let sent = 0
    let failed = 0
    const errors = []
    const isLinkExam = ['mcq','essay'].includes(exam.exam_type)
    const takeUrl = isLinkExam && exam.public_token ? quizTakeUrl(exam.public_token) : null

    for (const student of students) {
      try {
        const accessCode = isLinkExam ? generateAccessCode() : null
        await sendExamEmail({
          to: student.email,
          studentName: student.full_name,
          courseTitle: exam.course_title,
          examTitle: exam.title,
          dueDate: exam.due_date,
          questions,
          examType: exam.exam_type,
          quizUrl: takeUrl,
          accessCode,
        })
        await client.query(
          `INSERT INTO exam_deliveries (exam_id, student_id, delivered_at, email_sent, access_code)
           VALUES ($1, $2, NOW(), TRUE, $3)
           ON CONFLICT (exam_id, student_id)
           DO UPDATE SET delivered_at = NOW(), email_sent = TRUE, access_code = EXCLUDED.access_code`,
          [examId, student.id, accessCode]
        )
        sent++
      } catch (err) {
        failed++
        errors.push({ student: student.full_name, email: student.email, error: err.message })
      }
    }

    res.json({ sent, failed, errors, total: students.length, takeUrl })
  } catch (error) {
    next(error)
  } finally {
    client.release()
  }
}

export const getStudentExams = async (req, res, next) => {
  try {
    const studentResult = await query('SELECT id FROM students WHERE user_id = $1', [req.user.userId])
    const student = studentResult.rows[0]
    if (!student) throw httpError(404, 'Student profile not found')

    const result = await query(
      `SELECT d.id AS delivery_id,
              d.delivered_at,
              d.access_code,
              d.started_at,
              d.unlocked_at,
              ex.id AS exam_id,
              ex.title,
              ex.description,
              ex.due_date,
              ex.exam_type,
              ex.duration_minutes,
              ex.public_token,
              ex.results_release_at,
              c.title AS course_title,
              es.id AS submission_id,
              es.score AS submission_score,
              es.submitted_at,
              es.result_sent_at,
              COALESCE(
                json_agg(
                  json_build_object('id', eq.id, 'question_text', eq.question_text, 'order_index', eq.order_index)
                  ORDER BY eq.order_index ASC
                ) FILTER (WHERE eq.id IS NOT NULL AND ex.exam_type = 'essay'),
                '[]'::json
              ) AS questions
       FROM exam_deliveries d
       JOIN exams ex ON ex.id = d.exam_id
       JOIN courses c ON c.id = ex.course_id
       LEFT JOIN exam_questions eq ON eq.exam_id = ex.id
       LEFT JOIN exam_submissions es ON es.exam_id = ex.id AND es.student_id = d.student_id
       WHERE d.student_id = $1
       GROUP BY d.id, ex.id, c.title, es.id
       ORDER BY d.delivered_at DESC`,
      [student.id]
    )

    const now = new Date()
    const rows = result.rows.map((row) => {
      // MCQ scores stay hidden on the exam card until the release date (if any) passes
      const released = !row.results_release_at || new Date(row.results_release_at) <= now
      return {
        ...row,
        submission_score:
          row.exam_type === 'mcq' && !released ? null : row.submission_score,
        quiz_url: ['mcq','essay'].includes(row.exam_type) && row.public_token ? quizTakeUrl(row.public_token) : null,
      }
    })

    res.json(rows)
  } catch (error) {
    next(error)
  }
}

export const deleteExam = async (req, res, next) => {
  try {
    const examId = Number(req.params.examId)
    if (!examId) throw httpError(400, 'Valid examId is required')

    const result = await query('DELETE FROM exams WHERE id = $1 RETURNING id', [examId])
    if (!result.rows.length) throw httpError(404, 'Exam not found')
    res.json({ message: 'Exam deleted' })
  } catch (error) {
    next(error)
  }
}

// ── Public MCQ take flow (no auth; access code identifies the student) ──────

export const getPublicQuiz = async (req, res, next) => {
  try {
    const { token } = req.params
    if (!token) throw httpError(400, 'Exam token is required')

    const examResult = await query(
      `SELECT ex.id, ex.title, ex.description, ex.due_date, ex.exam_type, ex.public_token, ex.duration_minutes,
              ex.open_at, ex.close_at,
              c.title AS course_title
       FROM exams ex
       JOIN courses c ON c.id = ex.course_id
       WHERE ex.public_token = $1 AND ex.exam_type IN ('mcq','essay')`,
      [token]
    )
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')
    const exam = examResult.rows[0]

    // Do NOT leak questions/answers until unlocked with access code
    res.json({
      id: exam.id,
      title: exam.title,
      description: exam.description,
      due_date: exam.due_date,
      duration_minutes: exam.duration_minutes,
      exam_type: exam.exam_type,
      course_title: exam.course_title,
      locked: true,
    })
  } catch (error) {
    next(error)
  }
}

export const unlockPublicQuiz = async (req, res, next) => {
  try {
    const { token } = req.params
    const accessCode = String(req.body?.accessCode || req.body?.access_code || '').trim().toUpperCase()
    if (!token || !accessCode) throw httpError(400, 'Access code is required')

    const examResult = await query(
      `SELECT ex.id, ex.title, ex.description, ex.due_date, ex.exam_type, ex.public_token, ex.duration_minutes,
              ex.open_at, ex.close_at,
              c.title AS course_title
       FROM exams ex
       JOIN courses c ON c.id = ex.course_id
       WHERE ex.public_token = $1 AND ex.exam_type IN ('mcq','essay')`,
      [token]
    )
    if (!examResult.rows.length) throw httpError(404, 'Quiz not found')
    const exam = examResult.rows[0]

    const now = new Date()
    const windowErr = examWindowError(exam, now)
    if (windowErr) throw windowErr

    const deliveryResult = await query(
      `SELECT d.id AS delivery_id, d.student_id, d.access_code, d.unlocked_at, d.started_at, d.draft_answers, d.draft_saved_at,
              u.full_name AS student_name, u.email AS student_email, s.profile_image_url
       FROM exam_deliveries d
       JOIN students s ON s.id = d.student_id
       JOIN users u ON u.id = s.user_id
       WHERE d.exam_id = $1 AND UPPER(d.access_code) = $2`,
      [exam.id, accessCode]
    )
    if (!deliveryResult.rows.length) throw httpError(403, 'Invalid access code')
    const delivery = deliveryResult.rows[0]

    // Timer is anchored when the student clicks "Start Exam" (see startPublicExam).
    // until then, the full duration is offered so they can review before starting.
    const startedAt = getAttemptStart(delivery)

    // Server-computed remaining time (authoritative; duration_minutes = null → untimed)
    const remainingSeconds = remainingSecondsFor(exam, startedAt, now)
    if (remainingSeconds !== null && remainingSeconds <= 0) {
      // Auto-submit saved draft when student returns after expiry (offline-at-timeout case)
      const existingSub = await query(`SELECT id FROM exam_submissions WHERE exam_id = $1 AND student_id = $2`, [exam.id, delivery.student_id])
      if (!existingSub.rows.length) {
        const qRes = await query(
          exam.exam_type === 'mcq'
            ? `SELECT id, correct_answer FROM exam_questions WHERE exam_id=$1 ORDER BY order_index ASC`
            : `SELECT id FROM exam_questions WHERE exam_id=$1 ORDER BY order_index ASC`,
          [exam.id]
        )
        const questions = qRes.rows
        const finalAnswers = (delivery.draft_answers && typeof delivery.draft_answers === 'object') ? delivery.draft_answers : {}
        let normalizedAnswers = {}
        let score = null, correctCount = null, total = questions.length, status = exam.exam_type === 'mcq' ? 'submitted' : 'pending_marking'
        if (exam.exam_type === 'mcq') {
          const scored = scoreMcq(questions, finalAnswers)
          normalizedAnswers = scored.normalizedAnswers; score = scored.score; correctCount = scored.correctCount; total = scored.total
        } else {
          normalizedAnswers = normalizeEssayAnswers(questions, finalAnswers)
          status = 'pending_marking'
        }
        const ins = await query(
          `INSERT INTO exam_submissions (exam_id, student_id, delivery_id, answers, score, total_questions, correct_count, submitted_at, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),$8) ON CONFLICT (exam_id, student_id) DO NOTHING RETURNING id, submitted_at`,
          [exam.id, delivery.student_id, delivery.delivery_id, JSON.stringify(normalizedAnswers), score, total, correctCount, status]
        )
        await query(`UPDATE exam_deliveries SET draft_answers=$1, draft_saved_at=NOW() WHERE id=$2`, [JSON.stringify(normalizedAnswers), delivery.delivery_id])
        if (ins.rows.length && exam.exam_type === 'mcq') await upsertMcqResult(query, exam, delivery.student_id, score, now)
      }
      return res.status(403).json({ message: 'Exam time has expired. Your saved answers were submitted automatically.', auto_submitted: true })
    }

    const existing = await query(
      `SELECT id, score, total_questions, correct_count, submitted_at
       FROM exam_submissions WHERE exam_id = $1 AND student_id = $2`,
      [exam.id, delivery.student_id]
    )

    const questionsResult = await query(
      exam.exam_type === 'mcq'
        ? `SELECT id, question_text, order_index, options
           FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC`
        : `SELECT id, question_text, order_index
           FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC`,
      [exam.id]
    )

    // Strip correct_answer — never send to client
    const questions = questionsResult.rows.map((q) => ({
      id: q.id,
      question_text: q.question_text,
      order_index: q.order_index,
      options: exam.exam_type === 'mcq' ? (q.options || []) : undefined,
    }))

    const draftRes = await query(`SELECT draft_answers, draft_saved_at FROM exam_deliveries WHERE id = $1`, [delivery.delivery_id])
    const draftRow = draftRes.rows[0] || {}

    res.json({
      id: exam.id,
      title: exam.title,
      description: exam.description,
      due_date: exam.due_date,
      duration_minutes: exam.duration_minutes,
      remaining_seconds: remainingSeconds,
      started_at: startedAt,
      exam_type: exam.exam_type,
      course_title: exam.course_title,
      student_name: delivery.student_name,
      student_profile_image_url: delivery.profile_image_url || null,
      delivery_id: delivery.delivery_id,
      already_submitted: existing.rows.length > 0,
      submission: existing.rows[0] || null,
      draft_answers: draftRow.draft_answers || {},
      draft_saved_at: draftRow.draft_saved_at || null,
      questions,
    })
  } catch (error) {
    next(error)
  }
}

const examWindowError = (exam, now = new Date()) => {
  if (exam.open_at && now < new Date(exam.open_at)) return httpError(403, 'This exam is not open yet')
  if (exam.close_at && now > new Date(exam.close_at)) return httpError(403, 'This exam is now closed')
  return null
}

const getAttemptStart = (delivery) => delivery?.started_at || delivery?.unlocked_at || null

const remainingSecondsFor = (exam, startedAt, now = new Date()) => {
  if (!exam.duration_minutes || exam.duration_minutes <= 0) return null
  if (!startedAt) return exam.duration_minutes * 60
  const elapsed = Math.max(0, Math.floor((now - new Date(startedAt)) / 1000))
  return exam.duration_minutes * 60 - elapsed
}

const isTimedOut = (exam, startedAt, now = new Date(), graceSeconds = 30) => {
  if (!exam.duration_minutes || exam.duration_minutes <= 0 || !startedAt) return false
  const elapsed = (now - new Date(startedAt)) / 1000
  return elapsed > exam.duration_minutes * 60 + graceSeconds
}

const ensureDeliveryStarted = async (db, deliveryId, startedAt) => {
  if (startedAt) return startedAt
  const r = await db.query(
    `UPDATE exam_deliveries SET started_at = NOW(), unlocked_at = COALESCE(unlocked_at, NOW()) WHERE id = $1 RETURNING started_at`,
    [deliveryId]
  )
  return r.rows[0]?.started_at || new Date().toISOString()
}

const scoreMcq = (questions, answers) => {
  let correctCount = 0
  const normalizedAnswers = {}
  for (const q of questions) {
    const chosen = String(answers[q.id] ?? answers[String(q.id)] ?? '').toUpperCase().trim()
    normalizedAnswers[String(q.id)] = chosen
    if (chosen && chosen === String(q.correct_answer || '').toUpperCase()) correctCount++
  }
  const total = questions.length
  const score = total ? Math.round((correctCount / total) * 10000) / 100 : 0
  return { normalizedAnswers, correctCount, total, score }
}

const upsertMcqResult = async (db, exam, studentId, score, now = new Date()) => {
  const mcqReleased = !exam.results_release_at || new Date(exam.results_release_at) <= now
  try {
    await db.query(
      `INSERT INTO results (course_id, batch_id, student_id, result_type, score, status, published, uploaded_by, exam_id)
       SELECT e.course_id, e.batch_id, $2, 'Exam', $3, (CASE WHEN $3 >= 50 THEN 'Pass' ELSE 'Fail' END), $4, e.created_by, e.id
       FROM exams e WHERE e.id = $1
       ON CONFLICT (course_id, student_id, result_type)
       DO UPDATE SET score = EXCLUDED.score, status = EXCLUDED.status,
                     published = EXCLUDED.published, exam_id = EXCLUDED.exam_id`,
      [exam.id, studentId, score, mcqReleased]
    )
  } catch (err) {
    console.error('MCQ result upsert failed:', err.message)
  }
}

// Start a public quiz: anchors the timer on first start (later starts resume
// the same countdown). Requires the access code, exactly like unlock/submit.
export const startPublicExam = async (req, res, next) => {
  try {
    const { token } = req.params
    const accessCode = String(req.body?.accessCode || req.body?.access_code || '').trim().toUpperCase()
    if (!token || !accessCode) throw httpError(400, 'Access code is required')

    const examResult = await query(
      `SELECT id, title, exam_type, duration_minutes, open_at, close_at
       FROM exams
       WHERE public_token = $1 AND exam_type IN ('mcq','essay')`,
      [token]
    )
    if (!examResult.rows.length) throw httpError(404, 'Quiz not found')
    const exam = examResult.rows[0]

    const now = new Date()
    const windowErr = examWindowError(exam, now)
    if (windowErr) throw windowErr

    const deliveryResult = await query(
      `SELECT id AS delivery_id, access_code, started_at, unlocked_at
       FROM exam_deliveries
       WHERE exam_id = $1 AND UPPER(access_code) = $2`,
      [exam.id, accessCode]
    )
    if (!deliveryResult.rows.length) throw httpError(403, 'Invalid access code')
    const delivery = deliveryResult.rows[0]

    // Anchor the timer on first start — every later start resumes the same countdown
    let startedAt = getAttemptStart(delivery)
    if (!startedAt) {
      const started = await query(
        `UPDATE exam_deliveries SET started_at = NOW(), unlocked_at = COALESCE(unlocked_at, NOW()) WHERE id = $1 RETURNING started_at`,
        [delivery.delivery_id]
      )
      startedAt = started.rows[0].started_at
    }

    const remainingSeconds = remainingSecondsFor(exam, startedAt, now)
    res.json({ started_at: startedAt, remaining_seconds: remainingSeconds })
  } catch (error) {
    next(error)
  }
}

export const savePublicExamDraft = async (req, res, next) => {
  try {
    const { token } = req.params
    const accessCode = String(req.body?.accessCode || req.body?.access_code || '').trim().toUpperCase()
    const answers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {}
    if (!token || !accessCode) throw httpError(400, 'Access code is required')

    const examResult = await query(
      `SELECT ex.id, ex.exam_type, ex.duration_minutes, ex.open_at, ex.close_at
       FROM exams ex WHERE ex.public_token = $1 AND ex.exam_type IN ('mcq','essay')`, [token])
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')
    const exam = examResult.rows[0]
    const windowErr = examWindowError(exam, new Date())
    if (windowErr) throw windowErr

    const deliveryResult = await query(
      `SELECT d.id, d.student_id, d.started_at, d.unlocked_at
       FROM exam_deliveries d WHERE d.exam_id = $1 AND UPPER(d.access_code) = $2`,
      [exam.id, accessCode])
    if (!deliveryResult.rows.length) throw httpError(403, 'Invalid access code')
    const delivery = deliveryResult.rows[0]

    const existing = await query(`SELECT id FROM exam_submissions WHERE exam_id = $1 AND student_id = $2`, [exam.id, delivery.student_id])
    if (existing.rows.length) return res.json({ saved: false, already_submitted: true })

    const startedAt = getAttemptStart(delivery) || await ensureDeliveryStarted(query, delivery.id, null)
    if (isTimedOut(exam, startedAt, new Date(), 30)) return res.status(403).json({ message: 'Exam time has expired' })

    await query(`UPDATE exam_deliveries SET draft_answers=$1, draft_saved_at=NOW() WHERE id=$2`, [JSON.stringify(answers), delivery.id])
    res.json({ saved: true, draft_saved_at: new Date().toISOString() })
  } catch (error) { next(error) }
}
export const submitPublicQuiz = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const { token } = req.params
    const accessCode = String(req.body?.accessCode || req.body?.access_code || '').trim().toUpperCase()
    const answers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {}
    const auto = Boolean(req.body?.auto)

    if (!token || !accessCode) throw httpError(400, 'Access code is required')

    const examResult = await client.query(
      `SELECT ex.id, ex.title, ex.due_date, ex.exam_type, ex.duration_minutes,
              ex.course_id, ex.batch_id, ex.results_release_at, ex.open_at, ex.close_at
       FROM exams ex
       WHERE ex.public_token = $1 AND ex.exam_type IN ('mcq','essay')`,
      [token]
    )
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')
    const exam = examResult.rows[0]

    const now = new Date()
    const windowErr = examWindowError(exam, now)
    if (windowErr) throw windowErr

    const deliveryResult = await client.query(
      `SELECT d.id AS delivery_id, d.student_id, d.started_at, d.unlocked_at, d.draft_answers
       FROM exam_deliveries d
       WHERE d.exam_id = $1 AND UPPER(d.access_code) = $2`,
      [exam.id, accessCode]
    )
    if (!deliveryResult.rows.length) throw httpError(403, 'Invalid access code')
    const delivery = deliveryResult.rows[0]
    const startedAt = getAttemptStart(delivery)
    const timedOut = isTimedOut(exam, startedAt, now, 30)
    if (timedOut && !auto) {
      // allow finalization as auto-submitted using saved draft below
    }

    const existing = await client.query(
      `SELECT id, score, total_questions, correct_count, submitted_at FROM exam_submissions WHERE exam_id = $1 AND student_id = $2`,
      [exam.id, delivery.student_id]
    )
    if (existing.rows.length) {
      return res.status(200).json({
        message: 'You have already submitted this exam.',
        submission_id: existing.rows[0].id,
        submitted_at: existing.rows[0].submitted_at,
        already_submitted: true,
      })
    }

    const qRes = await client.query(
      exam.exam_type === 'mcq'
        ? `SELECT id, correct_answer FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC`
        : `SELECT id FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC`,
      [exam.id]
    )
    const questions = qRes.rows
    if (!questions.length) throw httpError(400, 'This exam has no questions')

    const finalAnswers = (Object.keys(answers).length ? answers : (delivery.draft_answers || {}))
    let normalizedAnswers = {}
    let score = null
    let correctCount = null
    let total = questions.length
    let status = exam.exam_type === 'mcq' ? ((auto || timedOut) ? 'submitted' : 'submitted') : 'pending_marking'
    if (exam.exam_type === 'mcq') {
      const scored = scoreMcq(questions, finalAnswers)
      normalizedAnswers = scored.normalizedAnswers; score = scored.score; correctCount = scored.correctCount; total = scored.total
    } else {
      normalizedAnswers = normalizeEssayAnswers(questions, finalAnswers)
      status = 'pending_marking'
    }

    await client.query('BEGIN')
    const insert = await client.query(
      `INSERT INTO exam_submissions
         (exam_id, student_id, delivery_id, answers, score, total_questions, correct_count, submitted_at, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8)
       ON CONFLICT (exam_id, student_id) DO NOTHING
       RETURNING id, score, total_questions, correct_count, submitted_at`,
      [exam.id, delivery.student_id, delivery.delivery_id, JSON.stringify(normalizedAnswers), score, total, correctCount, status]
    )
    await client.query(`UPDATE exam_deliveries SET draft_answers=$1, draft_saved_at=NOW() WHERE id=$2`, [JSON.stringify(normalizedAnswers), delivery.delivery_id])
    await client.query('COMMIT')

    if (!insert.rows.length) {
      const again = await query(`SELECT id, submitted_at FROM exam_submissions WHERE exam_id = $1 AND student_id = $2`, [exam.id, delivery.student_id])
      return res.status(200).json({
        message: 'You have already submitted this exam.',
        submission_id: again.rows[0]?.id,
        submitted_at: again.rows[0]?.submitted_at,
        already_submitted: true,
      })
    }

    if (exam.exam_type === 'mcq') await upsertMcqResult(client, exam, delivery.student_id, score, now)

    res.status(201).json({
      message: auto || timedOut ? 'Time is up. Your saved answers were submitted.' : 'Exam submitted successfully. Your result will be sent when the lecturer releases it.',
      submission_id: insert.rows[0].id,
      submitted_at: insert.rows[0].submitted_at,
      auto_submitted: auto || timedOut,
    })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
}

export const listExamSubmissions = async (req, res, next) => {
  try {
    const examId = Number(req.params.examId)
    if (!examId) throw httpError(400, 'Valid examId is required')

    const examResult = await query('SELECT id, title, exam_type FROM exams WHERE id = $1', [examId])
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')

    const questionsResult = await query(
      'SELECT id, question_text, order_index FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC',
      [examId]
    )

    // Lecturers may only see submissions for exams in their assigned courses
    if (req.user.role === 'lecturer') {
      const owned = await query(
        `SELECT 1 FROM exams ex JOIN courses c ON c.id = ex.course_id
         WHERE ex.id = $1 AND (c.lecturer_id = $2 OR c.secondary_lecturer_id = $2)`,
        [examId, req.user.userId]
      )
      if (!owned.rows.length) throw httpError(403, 'This exam is not in your assigned courses')
    }

    const result = await query(
      `SELECT es.*,
              u.full_name AS student_name,
              u.email AS student_email,
              s.matric_number
       FROM exam_submissions es
       JOIN students s ON s.id = es.student_id
       JOIN users u ON u.id = s.user_id
       WHERE es.exam_id = $1
       ORDER BY es.submitted_at DESC`,
      [examId]
    )

    res.json({
      exam: examResult.rows[0],
      questions: questionsResult.rows,
      submissions: result.rows,
    })
  } catch (error) {
    next(error)
  }
}

export const sendExamResults = async (req, res, next) => {
  try {
    const examId = Number(req.params.examId)
    if (!examId) throw httpError(400, 'Valid examId is required')

    const examResult = await query(
      `SELECT ex.*, c.title AS course_title
       FROM exams ex
       JOIN courses c ON c.id = ex.course_id
       WHERE ex.id = $1`,
      [examId]
    )
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')
    const exam = examResult.rows[0]
    if (exam.exam_type !== 'mcq') throw httpError(400, 'Result mailing is only for MCQ exams')

    const { studentIds } = req.body || {}
    let submissions
    if (Array.isArray(studentIds) && studentIds.length) {
      const idList = studentIds.map(Number).filter(Boolean)
      const result = await query(
        `SELECT es.*, u.full_name AS student_name, u.email AS student_email
         FROM exam_submissions es
         JOIN students s ON s.id = es.student_id
         JOIN users u ON u.id = s.user_id
         WHERE es.exam_id = $1 AND es.student_id = ANY($2::int[])`,
        [examId, idList]
      )
      submissions = result.rows
    } else {
      const result = await query(
        `SELECT es.*, u.full_name AS student_name, u.email AS student_email
         FROM exam_submissions es
         JOIN students s ON s.id = es.student_id
         JOIN users u ON u.id = s.user_id
         WHERE es.exam_id = $1 AND es.result_sent_at IS NULL`,
        [examId]
      )
      submissions = result.rows
    }

    let sent = 0
    let failed = 0
    const errors = []

    for (const sub of submissions) {
      try {
        await sendMcqResultEmail({
          to: sub.student_email,
          studentName: sub.student_name,
          courseTitle: exam.course_title,
          examTitle: exam.title,
          score: sub.score,
          correctCount: sub.correct_count,
          totalQuestions: sub.total_questions,
        })
        await query(
          `UPDATE exam_submissions SET result_sent_at = NOW() WHERE id = $1`,
          [sub.id]
        )
        sent++
      } catch (err) {
        failed++
        errors.push({ student: sub.student_name, email: sub.student_email, error: err.message })
      }
    }

    res.json({ sent, failed, errors, total: submissions.length })
  } catch (error) {
    next(error)
  }
}



const getStudentForUser = async (db, userId) => {
  const r = await db.query('SELECT id FROM students WHERE user_id = $1', [userId]);
  return r.rows[0] || null;
};

const assertExamEligibility = async (db, exam, studentId) => {
  const enrollmentResult = await db.query(
    `SELECT id FROM enrollments
     WHERE course_id = $1 AND student_id = $2 AND status IN ('active', 'completed', 'failed')
     LIMIT 1`,
    [exam.course_id, studentId]
  );
  if (!enrollmentResult.rows.length) throw httpError(403, 'You are not eligible to take this exam');
  const attendanceResult = await db.query(
    `SELECT COUNT(*)::int AS attendance_count
     FROM attendance_records ar
     JOIN attendance_sessions sa ON sa.id = ar.session_id
     WHERE sa.course_id = $1
       AND ($2::int IS NULL OR sa.batch_id = $2)
       AND ar.student_id = $3`,
    [exam.course_id, exam.batch_id, studentId]
  );
  const attendanceCount = attendanceResult.rows[0].attendance_count;
  const minRequired = Number(exam.min_attendance_required || 0);
  if (attendanceCount < minRequired) throw httpError(403, 'You are not eligible to take this exam');
};

const getOrCreateDelivery = async (db, examId, studentId) => {
  const ins = await db.query(
    `INSERT INTO exam_deliveries (exam_id, student_id, delivered_at, email_sent)
     VALUES ($1, $2, NOW(), FALSE)
     ON CONFLICT (exam_id, student_id) DO UPDATE SET exam_id = EXCLUDED.exam_id
     RETURNING id, started_at, unlocked_at, draft_answers, draft_saved_at`,
    [examId, studentId]
  );
  return ins.rows[0];
};

const normalizeEssayAnswers = (questions, answers) => {
  const out = {};
  for (const q of questions) {
    out[String(q.id)] = String(answers[q.id] ?? answers[String(q.id)] ?? '').trim();
  }
  return out;
};

const buildTakePayload = async (db, exam, student, delivery, submission) => {
  const now = new Date();
  const startedAt = getAttemptStart(delivery);
  const remainingSeconds = remainingSecondsFor(exam, startedAt, now);
  const qRes = await db.query(
    exam.exam_type === 'mcq'
      ? `SELECT id, question_text, order_index, options FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC`
      : `SELECT id, question_text, order_index FROM exam_questions WHERE exam_id = $1 ORDER BY order_index ASC`,
    [exam.id]
  );
  const questions = qRes.rows.map((q) => ({
    id: q.id,
    question_text: q.question_text,
    order_index: q.order_index,
    options: exam.exam_type === 'mcq' ? (q.options || []) : undefined,
  }));
  return {
    exam: { id: exam.id, title: exam.title, description: exam.description, due_date: exam.due_date, exam_type: exam.exam_type, duration_minutes: exam.duration_minutes, course_title: exam.course_title },
    student: { id: student.id, full_name: student.full_name || student.student_name, email: student.email || student.student_email, matric_no: student.matric_no || null, profile_image_url: student.profile_image_url || null },
    started_at: startedAt,
    remaining_seconds: remainingSeconds,
    duration_minutes: exam.duration_minutes,
    draft_answers: delivery?.draft_answers || {},
    draft_saved_at: delivery?.draft_saved_at || null,
    already_submitted: !!submission,
    submission: submission || null,
    questions,
  };
};

export const getStudentExamTake = async (req, res, next) => {
  try {
    const examId = Number(req.params.examId);
    if (!examId) throw httpError(400, 'Valid examId is required');
    const student = await getStudentForUser(query, req.user.userId);
    if (!student) throw httpError(404, 'Student profile not found');
    const examRes = await query(
      `SELECT ex.*, c.title AS course_title, c.min_attendance_required
       FROM exams ex JOIN courses c ON c.id = ex.course_id WHERE ex.id = $1`, [examId]);
    if (!examRes.rows.length) throw httpError(404, 'Exam not found');
    const exam = examRes.rows[0];
    if (!['mcq','essay'].includes(exam.exam_type)) throw httpError(400, 'This exam type is not taken in this interface');
    const windowErr = examWindowError(exam, new Date());
    if (windowErr) throw windowErr;
    await assertExamEligibility(query, exam, student.id);

    const subRes = await query(
      `SELECT id, score, total_questions, correct_count, submitted_at, status, answers, feedback_text
       FROM exam_submissions WHERE exam_id = $1 AND student_id = $2`, [examId, student.id]);
    const submission = subRes.rows[0] || null;

    // ensure delivery exists (credential flow may not have been emailed)
    let delivery = (await query(`SELECT id, started_at, unlocked_at, draft_answers, draft_saved_at FROM exam_deliveries WHERE exam_id=$1 AND student_id=$2`, [examId, student.id])).rows[0];
    if (!delivery) delivery = await getOrCreateDelivery(query, examId, student.id);

    const studentInfo = (await query(`SELECT s.id, u.full_name, u.email, s.matric_no, s.profile_image_url FROM students s JOIN users u ON u.id=s.user_id WHERE s.id=$1`, [student.id])).rows[0];
    let startedAt = getAttemptStart(delivery);

    // If already started, handle expiry auto-submit on resume
    if (!submission && startedAt) {
      const rem = remainingSecondsFor(exam, startedAt, new Date());
      if (rem !== null && rem <= 0) {
        const draft = delivery.draft_answers || {};
        return await finalizeStudentExam(req, res, next, { exam, student, delivery, answers: draft, auto: true });
      }
    }

    const payload = await buildTakePayload(query, exam, studentInfo, delivery, submission);
    payload.needs_confirmation = !submission && !startedAt;
    res.json(payload);
  } catch (error) { next(error); }
};

export const startStudentExamTake = async (req, res, next) => {
  try {
    const examId = Number(req.params.examId);
    if (!examId) throw httpError(400, 'Valid examId is required');
    const student = await getStudentForUser(query, req.user.userId);
    if (!student) throw httpError(404, 'Student profile not found');
    const examRes = await query(`SELECT ex.*, c.title AS course_title, c.min_attendance_required FROM exams ex JOIN courses c ON c.id=ex.course_id WHERE ex.id=$1`, [examId]);
    if (!examRes.rows.length) throw httpError(404, 'Exam not found');
    const exam = examRes.rows[0];
    if (!['mcq','essay'].includes(exam.exam_type)) throw httpError(400, 'This exam type is not taken in this interface');
    await assertExamEligibility(query, exam, student.id);
    const sub = await query('SELECT id FROM exam_submissions WHERE exam_id=$1 AND student_id=$2', [examId, student.id]);
    if (sub.rows.length) return res.json({ already_submitted: true });
    const delivery = (await query(`SELECT id, started_at, unlocked_at, draft_answers, draft_saved_at FROM exam_deliveries WHERE exam_id=$1 AND student_id=$2`, [examId, student.id])).rows[0]
      || await getOrCreateDelivery(query, examId, student.id);
    const startedAt = getAttemptStart(delivery) || await ensureDeliveryStarted(query, delivery.id, null);
    res.json({ started_at: startedAt, remaining_seconds: remainingSecondsFor(exam, startedAt, new Date()) });
  } catch (error) { next(error); }
};

export const saveStudentExamDraft = async (req, res, next) => {
  try {
    const examId = Number(req.params.examId);
    if (!examId) throw httpError(400, 'Valid examId is required');
    const student = await getStudentForUser(query, req.user.userId);
    if (!student) throw httpError(404, 'Student profile not found');
    const answers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {};
    const examRes = await query(`SELECT ex.*, c.min_attendance_required FROM exams ex JOIN courses c ON c.id=ex.course_id WHERE ex.id=$1`, [examId]);
    if (!examRes.rows.length) throw httpError(404, 'Exam not found');
    const exam = examRes.rows[0];
    if (!['mcq','essay'].includes(exam.exam_type)) throw httpError(400, 'This exam type is not taken in this interface');
    await assertExamEligibility(query, exam, student.id);
    const sub = await query('SELECT id FROM exam_submissions WHERE exam_id=$1 AND student_id=$2', [examId, student.id]);
    if (sub.rows.length) return res.json({ saved: false, already_submitted: true });
    const delivery = (await query(`SELECT id, started_at, unlocked_at FROM exam_deliveries WHERE exam_id=$1 AND student_id=$2`, [examId, student.id])).rows[0]
      || await getOrCreateDelivery(query, examId, student.id);
    const startedAt = getAttemptStart(delivery) || await ensureDeliveryStarted(query, delivery.id, null);
    if (isTimedOut(exam, startedAt, new Date(), 30)) return res.status(403).json({ message: 'Exam time has expired' });
    await query(`UPDATE exam_deliveries SET draft_answers=$1, draft_saved_at=NOW() WHERE exam_id=$2 AND student_id=$3`, [JSON.stringify(answers), examId, student.id]);
    res.json({ saved: true, draft_saved_at: new Date().toISOString() });
  } catch (error) { next(error); }
};

async function finalizeStudentExam(req, res, next, opts = {}) {
  const client = await pool.connect();
  try {
    const examId = opts.exam?.id || Number(req.params.examId);
    const auto = !!opts.auto;
    const student = opts.student || await getStudentForUser(client, req.user.userId);
    if (!student) throw httpError(404, 'Student profile not found');
    const exam = opts.exam || (await client.query(`SELECT ex.*, c.title AS course_title, c.min_attendance_required FROM exams ex JOIN courses c ON c.id=ex.course_id WHERE ex.id=$1`, [examId])).rows[0];
    if (!exam) throw httpError(404, 'Exam not found');
    if (!['mcq','essay'].includes(exam.exam_type)) throw httpError(400, 'This exam type is not taken in this interface');
    const answers = (opts.answers && typeof opts.answers === 'object') ? opts.answers : (req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers : {});

    const existing = await client.query(`SELECT id, submitted_at, status, score FROM exam_submissions WHERE exam_id=$1 AND student_id=$2`, [exam.id, student.id]);
    if (existing.rows.length) {
      return res.status(200).json({ message: 'Already submitted', submission_id: existing.rows[0].id, submitted_at: existing.rows[0].submitted_at, already_submitted: true });
    }

    const delivery = opts.delivery || (await client.query(`SELECT id, started_at, unlocked_at, draft_answers FROM exam_deliveries WHERE exam_id=$1 AND student_id=$2`, [exam.id, student.id])).rows[0] || await getOrCreateDelivery(client, exam.id, student.id);
    const startedAt = getAttemptStart(delivery) || await ensureDeliveryStarted(client, delivery.id, null);
    const now = new Date();
    const timedOut = isTimedOut(exam, startedAt, now, 30);
    if (timedOut && !auto) {
      // if client is late but we have draft, accept as auto-submitted
    }

    const qRes = await client.query(
      exam.exam_type === 'mcq'
        ? `SELECT id, correct_answer FROM exam_questions WHERE exam_id=$1 ORDER BY order_index ASC`
        : `SELECT id FROM exam_questions WHERE exam_id=$1 ORDER BY order_index ASC`,
      [exam.id]
    );
    const questions = qRes.rows;
    if (!questions.length) throw httpError(400, 'This exam has no questions');

    let normalizedAnswers = {};
    let score = null; let correctCount = null; let total = questions.length;
    let status = exam.exam_type === 'mcq' ? (auto || timedOut ? 'auto_submitted' : 'submitted') : 'pending_marking';
    if (exam.exam_type === 'mcq') {
      const scored = scoreMcq(questions, answers);
      normalizedAnswers = scored.normalizedAnswers; score = scored.score; correctCount = scored.correctCount; total = scored.total;
    } else {
      normalizedAnswers = normalizeEssayAnswers(questions, answers);
      // essay: keep pending_marking; mark auto_submitted via status only if timed out
      status = (auto || timedOut) ? 'pending_marking' : 'pending_marking';
    }

    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO exam_submissions (exam_id, student_id, delivery_id, answers, score, total_questions, correct_count, submitted_at, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NOW(),$8)
       ON CONFLICT (exam_id, student_id) DO NOTHING
       RETURNING id, submitted_at`,
      [exam.id, student.id, delivery.id, JSON.stringify(normalizedAnswers), score, total, correctCount, status]
    );
    await client.query(`UPDATE exam_deliveries SET draft_answers=$1, draft_saved_at=NOW() WHERE id=$2`, [JSON.stringify(normalizedAnswers), delivery.id]);
    await client.query('COMMIT');

    if (!ins.rows.length) {
      const again = await query(`SELECT id, submitted_at FROM exam_submissions WHERE exam_id=$1 AND student_id=$2`, [exam.id, student.id]);
      return res.status(200).json({ message: 'Already submitted', submission_id: again.rows[0]?.id, submitted_at: again.rows[0]?.submitted_at, already_submitted: true });
    }

    if (exam.exam_type === 'mcq') await upsertMcqResult(client, exam, student.id, score, now);

    return res.status(201).json({
      message: auto || timedOut ? 'Time is up. Your saved answers were submitted.' : 'Exam submitted successfully.',
      submission_id: ins.rows[0].id,
      submitted_at: ins.rows[0].submitted_at,
      auto_submitted: auto || timedOut,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    next(error);
  } finally { client.release(); }
}

export const submitStudentExamTake = async (req, res, next) => {
  return finalizeStudentExam(req, res, next);
};

export const submitStudentExam = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const examId = Number(req.params.examId)
    if (!examId) throw httpError(400, 'Valid examId is required')

    const { answers, type } = req.body || {}
    if (!type || !['essay', 'assignment', 'paper'].includes(type)) {
      throw httpError(400, 'type must be essay, paper or assignment')
    }

    const studentResult = await client.query(
      'SELECT id FROM students WHERE user_id = $1',
      [req.user.userId]
    )
    const student = studentResult.rows[0]
    if (!student) throw httpError(404, 'Student profile not found')
    const studentId = student.id

    const examResult = await client.query(
      `SELECT ex.id, ex.course_id, ex.batch_id, ex.exam_type,
              c.min_attendance_required
       FROM exams ex
       JOIN courses c ON c.id = ex.course_id
       WHERE ex.id = $1`,
      [examId]
    )
    if (!examResult.rows.length) throw httpError(404, 'Exam not found')
    const exam = examResult.rows[0]

    const enrollmentResult = await client.query(
      `SELECT id FROM enrollments
       WHERE course_id = $1 AND student_id = $2 AND status IN ('active', 'completed', 'failed')
       LIMIT 1`,
      [exam.course_id, studentId]
    )
    if (!enrollmentResult.rows.length) {
      throw httpError(403, 'You are not eligible to submit this exam')
    }

    const attendanceResult = await client.query(
      `SELECT COUNT(*)::int AS attendance_count
       FROM attendance_records ar
       JOIN attendance_sessions sa ON sa.id = ar.session_id
       WHERE sa.course_id = $1
         AND ($2::int IS NULL OR sa.batch_id = $2)
         AND ar.student_id = $3`,
      [exam.course_id, exam.batch_id, studentId]
    )
    const attendanceCount = attendanceResult.rows[0].attendance_count
    const minRequired = Number(exam.min_attendance_required || 0)
    if (attendanceCount < minRequired) {
      throw httpError(403, 'You are not eligible to submit this exam')
    }

    const existing = await client.query(
      'SELECT id FROM exam_submissions WHERE exam_id = $1 AND student_id = $2',
      [examId, studentId]
    )
    if (existing.rows.length) {
      throw httpError(400, 'Already submitted')
    }

    const insert = await client.query(
      `INSERT INTO exam_submissions (exam_id, student_id, answers, status, submitted_at)
       VALUES ($1, $2, $3, 'pending_marking', NOW())
       RETURNING id`,
      [examId, studentId, JSON.stringify(answers || {})]
    )

    res.status(201).json({ submissionId: insert.rows[0].id, status: 'pending_marking' })
  } catch (error) {
    next(error)
  } finally {
    client.release()
  }
}

export const markSubmission = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const examId = Number(req.params.id)
    const submissionId = Number(req.params.submissionId)
    if (!examId) throw httpError(400, 'Valid examId is required')
    if (!submissionId) throw httpError(400, 'Valid submissionId is required')

    const { score, feedback } = req.body || {}
    const gradedBy = req.user.userId

    if (score === undefined || score === null || score === '') {
      throw httpError(400, 'score is required')
    }
    const numericScore = Number(score)
    if (Number.isNaN(numericScore) || numericScore < 0 || numericScore > 100) {
      throw httpError(400, 'score must be between 0 and 100')
    }

    // Lecturers may only mark exams in their assigned courses
    if (req.user.role === 'lecturer') {
      const owned = await client.query(
        `SELECT 1 FROM exams ex JOIN courses c ON c.id = ex.course_id
         WHERE ex.id = $1 AND (c.lecturer_id = $2 OR c.secondary_lecturer_id = $2)`,
        [examId, gradedBy]
      )
      if (!owned.rows.length) throw httpError(403, 'This exam is not in your assigned courses')
    }

    await client.query('BEGIN')

    const update = await client.query(
      `UPDATE exam_submissions
       SET status = 'marked', score = $1, feedback_text = $2, graded_by = $3, graded_at = NOW()
       WHERE id = $4 AND exam_id = $5
       RETURNING *`,
      [numericScore, feedback || null, gradedBy, submissionId, examId]
    )
    if (!update.rows.length) throw httpError(404, 'Submission not found')

    // Marks publish immediately — students see the result in the LMS Results page
    // and their student details, along with the lecturer's feedback.
    await client.query(
      `INSERT INTO results (course_id, batch_id, student_id, result_type, score, status, published, published_at, feedback_text, uploaded_by, exam_id)
       SELECT e.course_id, e.batch_id, s.student_id, 'Exam', $1,
              (CASE WHEN $1 >= 50 THEN 'Pass' ELSE 'Fail' END), TRUE, NOW(), $2, $3, e.id
       FROM exams e, exam_submissions s
       WHERE e.id = $4 AND s.id = $5
       ON CONFLICT (course_id, student_id, result_type)
       DO UPDATE SET score = EXCLUDED.score, status = EXCLUDED.status,
                     published = TRUE, published_at = NOW(), feedback_text = EXCLUDED.feedback_text,
                     uploaded_by = EXCLUDED.uploaded_by, exam_id = EXCLUDED.exam_id`,
      [numericScore, feedback || null, gradedBy, examId, submissionId]
    )

    await client.query('COMMIT')
    res.json(update.rows[0])
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
}

export const publishExamResults = async (req, res, next) => {
  try {
    const examId = Number(req.params.id)
    if (!examId) throw httpError(400, 'Valid examId is required')

    const result = await query(
      `UPDATE results
       SET published = TRUE, published_at = NOW()
       WHERE course_id = (SELECT course_id FROM exams WHERE id = $1)
         AND result_type = 'Exam'`,
      [examId]
    )

    res.json({ published: true, updated: result.rowCount })
  } catch (error) {
    next(error)
  }
}

// ── Lecturer marking portal ─────────────────────────────────────────
// Exams a lecturer can mark: courses they own or co-own. Admins see everything.
export const listMarkingExams = async (req, res, next) => {
  try {
    const isLecturer = req.user.role === 'lecturer'
    const scope = isLecturer
      ? 'AND (c.lecturer_id = $1 OR c.secondary_lecturer_id = $1)'
      : ''

    const result = await query(
      `SELECT ex.id, ex.title, ex.description, ex.exam_type, ex.due_date,
              ex.duration_minutes, ex.results_release_at,
              c.id AS course_id, c.title AS course_title,
              (SELECT COUNT(*)::int FROM exam_deliveries d WHERE d.exam_id = ex.id) AS delivered_count,
              (SELECT COUNT(*)::int FROM exam_submissions es WHERE es.exam_id = ex.id) AS submitted_count,
              (SELECT COUNT(*)::int FROM exam_submissions es WHERE es.exam_id = ex.id AND es.status = 'pending_marking') AS pending_marking_count,
              (SELECT COUNT(*)::int FROM exam_submissions es WHERE es.exam_id = ex.id AND es.status = 'marked') AS marked_count,
              (SELECT COUNT(*)::int FROM exam_submissions es WHERE es.exam_id = ex.id AND es.result_sent_at IS NULL) AS results_pending_release
       FROM exams ex
       JOIN courses c ON c.id = ex.course_id
       WHERE 1 = 1 ${scope}
       ORDER BY ex.due_date DESC NULLS LAST, ex.id DESC`,
      isLecturer ? [req.user.userId] : []
    )

    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}

// Set / update the date when MCQ results become visible to students
export const setExamResultsRelease = async (req, res, next) => {
  try {
    const examId = Number(req.params.examId)
    if (!examId) throw httpError(400, 'Valid examId is required')

    if (req.user.role === 'lecturer') {
      const owned = await query(
        `SELECT 1 FROM exams ex JOIN courses c ON c.id = ex.course_id
         WHERE ex.id = $1 AND (c.lecturer_id = $2 OR c.secondary_lecturer_id = $2)`,
        [examId, req.user.userId]
      )
      if (!owned.rows.length) throw httpError(403, 'This exam is not in your assigned courses')
    }

    let releaseAt = null
    if (req.body?.releaseAt) {
      const d = new Date(req.body.releaseAt)
      if (Number.isNaN(d.getTime())) throw httpError(400, 'releaseAt must be a valid date')
      releaseAt = d.toISOString()
    }

    const updated = await query(
      `UPDATE exams SET results_release_at = $1 WHERE id = $2 RETURNING id, results_release_at`,
      [releaseAt, examId]
    )
    if (!updated.rows.length) throw httpError(404, 'Exam not found')
    res.json(updated.rows[0])
  } catch (error) {
    next(error)
  }
}
