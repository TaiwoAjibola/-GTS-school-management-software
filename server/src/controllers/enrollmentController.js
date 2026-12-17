import { pool, query } from '../db/pool.js'
import { httpError } from '../utils/httpError.js'

export const enrollStudentToBatch = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const { studentId, batchId } = req.body

    if (!studentId || !batchId) {
      throw httpError(400, 'studentId and batchId are required')
    }

    await client.query('BEGIN')

    const batchResult = await client.query(
      `SELECT b.id, b.course_id, b.status
       FROM batches b
       WHERE b.id = $1 FOR UPDATE`,
      [batchId]
    )
    const batch = batchResult.rows[0]

    if (!batch) {
      throw httpError(404, 'Batch not found')
    }

    if (!['ongoing', 'upcoming'].includes(batch.status)) {
      throw httpError(400, 'Student can only be enrolled into an ongoing or upcoming batch')
    }

    const studentResult = await client.query(
      'SELECT id, status FROM students WHERE id = $1',
      [studentId]
    )
    const student = studentResult.rows[0]
    if (!student) {
      throw httpError(404, 'Student not found')
    }

    const existingActive = await client.query(
      `SELECT e.id
       FROM enrollments e
       JOIN batches b ON b.id = e.batch_id
       WHERE e.student_id = $1
         AND b.course_id = $2
         AND e.status = 'active'
         AND b.status IN ('ongoing', 'upcoming')
       LIMIT 1`,
      [studentId, batch.course_id]
    )

    if (existingActive.rows.length) {
      throw httpError(409, 'Student is already actively enrolled in a running batch of this course')
    }

    const existingInBatch = await client.query(
      `SELECT id FROM enrollments WHERE student_id = $1 AND batch_id = $2 LIMIT 1`,
      [studentId, batchId]
    )

    if (existingInBatch.rows.length) {
      throw httpError(409, 'Student already enrolled in this batch')
    }

    const result = await client.query(
      `INSERT INTO enrollments (course_id, batch_id, student_id, status, course_plan_item_id)
       VALUES ($1, $2, $3, 'active',
         (SELECT cpi.id FROM course_plan_items cpi
          JOIN course_plans p ON p.id = cpi.plan_id
          WHERE cpi.course_id = $1 AND p.is_active = TRUE
          ORDER BY cpi.sort_order ASC LIMIT 1))
       RETURNING *`,
      [batch.course_id, batchId, studentId]
    )

    await client.query(
      `INSERT INTO student_activity_logs (student_id, action, details, actor_user_id)
       VALUES ($1, 'enrolled_to_batch', $2::jsonb, $3)`,
      [studentId, JSON.stringify({ batchId, courseId: batch.course_id }), req.user.userId]
    )

    // First-course assignment: record the course for students whose first course is unknown.
    await client.query(
      `UPDATE students SET first_course_id = $2 WHERE id = $1 AND first_course_id IS NULL`,
      [studentId, batch.course_id]
    )

    await client.query('COMMIT')

    res.status(201).json(result.rows[0])
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
}

export const listEnrollmentsByBatch = async (req, res, next) => {
  try {
    const batchId = Number(req.params.batchId)
    if (!batchId) {
      throw httpError(400, 'Valid batchId is required')
    }

    const result = await query(
      `SELECT e.id,
              e.student_id,
              e.status,
              e.notes,
              e.enrolled_at,
              e.completed_at,
              s.matric_no,
              s.status AS student_status,
              u.full_name,
              u.email,
              r.status AS result_status,
              r.score
       FROM enrollments e
       JOIN students s ON s.id = e.student_id
       JOIN users u ON u.id = s.user_id
       LEFT JOIN results r ON r.batch_id = e.batch_id AND r.student_id = e.student_id
       WHERE e.batch_id = $1
       ORDER BY u.full_name ASC`,
      [batchId]
    )

    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}

export const getStudentHistory = async (req, res, next) => {
  try {
    const studentId = Number(req.params.studentId)
    if (!studentId) {
      throw httpError(400, 'Valid studentId is required')
    }

    const enrollments = await query(
      `SELECT e.id,
              e.status,
              e.notes,
              e.enrolled_at,
              e.completed_at,
              e.course_id,
              e.auto_enrolled,
              c.title AS course_title,
              c.course_code,
              co.id AS cohort_id,
              co.name AS cohort_name,
              cpi.start_date AS plan_start_date,
              cpi.end_date AS plan_end_date,
              rr.status AS result_status,
              rr.score,
              rr.result_type
       FROM enrollments e
       JOIN courses c ON c.id = e.course_id
       LEFT JOIN students st ON st.id = e.student_id
       LEFT JOIN cohorts co ON co.id = st.cohort_id
       LEFT JOIN course_plan_items cpi ON cpi.course_id = e.course_id
       LEFT JOIN LATERAL (
         SELECT r.status, r.score, r.result_type
         FROM results r
         WHERE r.course_id = e.course_id
           AND r.student_id = e.student_id
         ORDER BY r.uploaded_at DESC
         LIMIT 1
       ) rr ON TRUE
       WHERE e.student_id = $1
       ORDER BY e.enrolled_at DESC`,
      [studentId]
    )

    const activities = await query(
      `SELECT action, details, actor_user_id, created_at
       FROM student_activity_logs
       WHERE student_id = $1
       ORDER BY created_at DESC`,
      [studentId]
    )

    res.json({
      enrollments: enrollments.rows,
      activities: activities.rows,
    })
  } catch (error) {
    next(error)
  }
}

export const updateEnrollmentNotes = async (req, res, next) => {
  try {
    const enrollmentId = Number(req.params.enrollmentId)
    const { notes } = req.body

    if (!enrollmentId) {
      throw httpError(400, 'Valid enrollmentId is required')
    }

    const existing = await query('SELECT id, student_id FROM enrollments WHERE id = $1', [enrollmentId])
    const row = existing.rows[0]
    if (!row) {
      throw httpError(404, 'Enrollment not found')
    }

    await query('UPDATE enrollments SET notes = $1 WHERE id = $2', [notes || null, enrollmentId])
    await query(
      `INSERT INTO student_activity_logs (student_id, action, details, actor_user_id)
       VALUES ($1, 'enrollment_notes_updated', $2::jsonb, $3)`,
      [row.student_id, JSON.stringify({ enrollmentId }), req.user.userId]
    )

    res.json({ message: 'Enrollment notes updated' })
  } catch (error) {
    next(error)
  }
}

export const withdrawEnrollment = async (req, res, next) => {
  try {
    const enrollmentId = Number(req.params.enrollmentId)
    const { reason } = req.body

    if (!enrollmentId) {
      throw httpError(400, 'Valid enrollmentId is required')
    }

    const existing = await query('SELECT id, student_id, course_id, status FROM enrollments WHERE id = $1', [enrollmentId])
    const row = existing.rows[0]
    if (!row) {
      throw httpError(404, 'Enrollment not found')
    }

    if (row.status !== 'active') {
      throw httpError(400, `Cannot withdraw enrollment with status '${row.status}'`)
    }

    await query(
      `UPDATE enrollments SET status = 'withdrawn', withdrawn_reason = $1, completed_at = NOW() WHERE id = $2`,
      [reason || null, enrollmentId]
    )
    await query(
      `INSERT INTO student_activity_logs (student_id, action, details, actor_user_id)
       VALUES ($1, 'enrollment_withdrawn', $2::jsonb, $3)`,
      [row.student_id, JSON.stringify({ enrollmentId, courseId: row.course_id, reason }), req.user.userId]
    )

    res.json({ message: 'Enrollment withdrawn', enrollmentId })
  } catch (error) {
    next(error)
  }
}

export const listEnrollmentCandidates = async (req, res, next) => {
  try {
    const courseId = Number(req.query.courseId || 0)
    const cohortId = Number(req.query.cohortId || 0)
    const allStatuses = req.query.allStatuses === 'true'
    if (!courseId) {
      throw httpError(400, 'courseId is required')
    }

    const result = await query(
      `SELECT s.id,
              s.matric_no,
              s.status,
              s.cohort_id,
              u.full_name,
              u.email,
              COALESCE(latest.status, '') AS latest_enrollment_status,
              COALESCE(latest.result_status, '') AS latest_result_status,
              CASE
                WHEN latest.result_status = 'Fail' OR latest.status = 'failed' THEN 'retake_failed'
                WHEN latest.status = 'withdrawn' THEN 'rejoin_withdrawn'
                ELSE 'new_candidate'
              END AS enrollment_reason
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN LATERAL (
         SELECT e.status,
                rr.status AS result_status
         FROM enrollments e
         LEFT JOIN LATERAL (
           SELECT r.status
           FROM results r
           WHERE r.course_id = e.course_id AND r.student_id = e.student_id
           ORDER BY r.uploaded_at DESC
           LIMIT 1
         ) rr ON TRUE
         WHERE e.student_id = s.id
           AND e.course_id = $1
         ORDER BY e.enrolled_at DESC
         LIMIT 1
       ) latest ON TRUE
       WHERE ${allStatuses ? 'TRUE' : "s.status IN ('Active', 'Graduating')"}
         AND ($2 = 0 OR s.cohort_id = $2)
         AND NOT EXISTS (
           SELECT 1
           FROM enrollments ea
           WHERE ea.student_id = s.id
             AND ea.course_id = $1
             AND ea.status = 'active'
         )
         AND (
           latest.status IS NULL
           OR latest.result_status IS DISTINCT FROM 'Pass'
         )
       ORDER BY
         CASE
           WHEN latest.result_status = 'Fail' OR latest.status = 'failed' THEN 1
           WHEN latest.status = 'withdrawn' THEN 2
           ELSE 3
         END,
         u.full_name ASC`,
      [courseId, cohortId]
    )

    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}

export const listEnrollmentsByCourse = async (req, res, next) => {
  try {
    const courseId = Number(req.params.courseId)
    if (!courseId) {
      throw httpError(400, 'Valid courseId is required')
    }

    const result = await query(
      `SELECT e.id,
              e.student_id,
              e.status,
              e.notes,
              e.enrolled_at,
              e.completed_at,
              s.matric_no,
              s.status AS student_status,
              s.cohort_id,
              u.full_name,
              u.email,
              r.status AS result_status,
              r.score
       FROM enrollments e
       JOIN students s ON s.id = e.student_id
       JOIN users u ON u.id = s.user_id
       LEFT JOIN results r ON r.course_id = e.course_id AND r.student_id = e.student_id
       WHERE e.course_id = $1
       ORDER BY s.cohort_id ASC NULLS LAST, u.full_name ASC`,
      [courseId]
    )

    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}

export const enrollStudentToCourse = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const { studentId, courseId } = req.body

    if (!studentId || !courseId) {
      throw httpError(400, 'studentId and courseId are required')
    }

    await client.query('BEGIN')

    const studentResult = await client.query(
      'SELECT id, status FROM students WHERE id = $1',
      [studentId]
    )
    const student = studentResult.rows[0]
    if (!student) throw httpError(404, 'Student not found')

    const courseResult = await client.query('SELECT id FROM courses WHERE id = $1', [courseId])
    if (!courseResult.rows.length) throw httpError(404, 'Course not found')

    const existing = await client.query(
      `SELECT id FROM enrollments WHERE student_id = $1 AND course_id = $2 AND status = 'active' LIMIT 1`,
      [studentId, courseId]
    )
    if (existing.rows.length) {
      throw httpError(409, 'Student is already actively enrolled in this course')
    }

    const result = await client.query(
      `INSERT INTO enrollments (course_id, batch_id, student_id, status, course_plan_item_id)
       VALUES ($1, NULL, $2, 'active',
         (SELECT cpi.id FROM course_plan_items cpi
          JOIN course_plans p ON p.id = cpi.plan_id
          WHERE cpi.course_id = $1 AND p.is_active = TRUE
          ORDER BY cpi.sort_order ASC LIMIT 1))
       RETURNING *`,
      [courseId, studentId]
    )

    await client.query(
      `INSERT INTO student_activity_logs (student_id, action, details, actor_user_id)
       VALUES ($1, 'enrolled_to_course', $2::jsonb, $3)`,
      [studentId, JSON.stringify({ courseId }), req.user.userId]
    )

    // First-course assignment: when a student is enrolled (admitted into a course)
    // and we don't yet know their first course, record this course as theirs.
    await client.query(
      `UPDATE students SET first_course_id = $2 WHERE id = $1 AND first_course_id IS NULL`,
      [studentId, courseId]
    )

    await client.query('COMMIT')
    res.status(201).json(result.rows[0])
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
}

// Bulk-enroll multiple students into a course in one request.
// Skips students already actively enrolled (no error thrown for them).
export const bulkEnrollStudents = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const { courseId, studentIds, batchId } = req.body
    if (!courseId || !Array.isArray(studentIds) || studentIds.length === 0) {
      throw httpError(400, 'courseId and a non-empty studentIds array are required')
    }

    const courseResult = await client.query(`SELECT id FROM courses WHERE id = $1`, [courseId])
    if (!courseResult.rows.length) throw httpError(404, 'Course not found')

    // Optional: enroll into a batch (for the "by batch" flow).
    let resolvedBatchId = null
    if (batchId) {
      const batchResult = await client.query('SELECT id, course_id FROM batches WHERE id = $1', [batchId])
      const batch = batchResult.rows[0]
      if (!batch) throw httpError(404, 'Batch not found')
      if (Number(batch.course_id) !== Number(courseId)) throw httpError(400, 'Batch does not belong to this course')
      resolvedBatchId = batch.id
    }

    await client.query('BEGIN')

    let enrolled = 0
    let skipped = 0

    for (const studentId of studentIds) {
      const existing = await client.query(
        `SELECT id FROM enrollments WHERE student_id = $1 AND course_id = $2 AND status = 'active' LIMIT 1`,
        [studentId, courseId]
      )
      if (existing.rows.length) { skipped++; continue }

      await client.query(
        `INSERT INTO enrollments (course_id, batch_id, student_id, status, course_plan_item_id)
         VALUES ($1, $2, $3, 'active',
           (SELECT cpi.id FROM course_plan_items cpi
            JOIN course_plans p ON p.id = cpi.plan_id
            WHERE cpi.course_id = $1 AND p.is_active = TRUE
            ORDER BY cpi.sort_order ASC LIMIT 1))`,
        [courseId, resolvedBatchId, studentId]
      )
      await client.query(
        `INSERT INTO student_activity_logs (student_id, action, details, actor_user_id)
         VALUES ($1, 'enrolled_to_course', $2::jsonb, $3)`,
        [studentId, JSON.stringify({ courseId }), req.user.userId]
      )
      await client.query(
        `UPDATE students SET first_course_id = $2 WHERE id = $1 AND first_course_id IS NULL`,
        [studentId, courseId]
      )
      enrolled++
    }

    await client.query('COMMIT')
    res.status(201).json({ enrolled, skipped })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
}

export const getStudentTimeline = async (req, res, next) => {
  try {
    const studentId = Number(req.params.studentId)
    if (!studentId) throw httpError(400, 'Valid studentId is required')

    const [transitions, enrollments, activities] = await Promise.all([
      query(
        `SELECT sst.*, u.full_name AS changed_by_name
         FROM student_status_transitions sst
         LEFT JOIN users u ON u.id = sst.changed_by
         WHERE sst.student_id = $1
         ORDER BY sst.changed_at DESC`,
        [studentId]
      ),
      query(
        `SELECT e.id, e.course_id, e.status, e.auto_enrolled, e.notes,
                e.enrolled_at, e.completed_at, e.withdrawn_reason,
                c.title AS course_title, c.course_code,
                cpi.start_date AS plan_start_date, cpi.end_date AS plan_end_date,
                co.name AS cohort_name,
                rr.status AS result_status, rr.score
         FROM enrollments e
         JOIN courses c ON c.id = e.course_id
         LEFT JOIN course_plan_items cpi ON cpi.course_id = e.course_id
         LEFT JOIN cohorts co ON co.id = e.batch_id
         LEFT JOIN LATERAL (
           SELECT r.status, r.score
           FROM results r
           WHERE r.course_id = e.course_id AND r.student_id = e.student_id
           ORDER BY r.uploaded_at DESC
           LIMIT 1
         ) rr ON TRUE
         WHERE e.student_id = $1
         ORDER BY e.enrolled_at DESC`,
        [studentId]
      ),
      query(
        `SELECT sal.*, u.full_name AS actor_name
         FROM student_activity_logs sal
         LEFT JOIN users u ON u.id = sal.actor_user_id
         WHERE sal.student_id = $1
         ORDER BY sal.created_at DESC`,
        [studentId]
      ),
    ])

    // Merge all events into a single unified timeline
    const timeline = [
      ...transitions.rows.map((t) => ({
        type: 'status_transition',
        id: `st-${t.id}`,
        from_status: t.from_status,
        to_status: t.to_status,
        reason: t.reason,
        actor: t.changed_by_name,
        timestamp: t.changed_at,
      })),
      ...enrollments.rows.map((e) => ({
        type: 'enrollment',
        id: `enr-${e.id}`,
        course_title: e.course_title,
        course_code: e.course_code,
        status: e.status,
        auto_enrolled: e.auto_enrolled,
        plan_start_date: e.plan_start_date,
        plan_end_date: e.plan_end_date,
        cohort_name: e.cohort_name,
        result_status: e.result_status,
        score: e.score,
        notes: e.notes,
        withdrawn_reason: e.withdrawn_reason,
        timestamp: e.enrolled_at,
        completed_at: e.completed_at,
      })),
      ...activities.rows.map((a) => ({
        type: 'activity',
        id: `act-${a.id}`,
        action: a.action,
        details: a.details,
        actor: a.actor_name,
        timestamp: a.created_at,
      })),
    ]

    timeline.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))

    res.json({
      timeline,
      enrollments: enrollments.rows,
      transitions: transitions.rows,
      activities: activities.rows,
    })
  } catch (error) {
    next(error)
  }
}

export const autoCompleteEnrollments = async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM auto_complete_enrollments()')
    res.json({
      completed: result.rows.length,
      details: result.rows,
    })
  } catch (error) {
    next(error)
  }
}

export const autoEnrollStudents = async (req, res, next) => {
  try {
    const result = await query('SELECT * FROM auto_enroll_students()')
    res.json({
      enrolled: result.rows.length,
      details: result.rows,
    })
  } catch (error) {
    next(error)
  }
}

export const copyEnrollmentsFromCourse = async (req, res, next) => {
  const client = await pool.connect()
  try {
    const { targetCourseId, sourceCourseId } = req.body
    if (!targetCourseId || !sourceCourseId) {
      throw httpError(400, 'targetCourseId and sourceCourseId are required')
    }
    if (Number(targetCourseId) === Number(sourceCourseId)) {
      throw httpError(400, 'Source and target courses must be different')
    }

    await client.query('BEGIN')

    const courseCheck = await client.query(
      'SELECT id FROM courses WHERE id IN ($1, $2)',
      [targetCourseId, sourceCourseId]
    )
    if (courseCheck.rows.length < 2) {
      throw httpError(404, 'One or both courses not found')
    }

    const sourceStudents = await client.query(
      `SELECT DISTINCT student_id FROM enrollments WHERE course_id = $1`,
      [sourceCourseId]
    )

    let copied = 0
    let skipped = 0

    for (const { student_id } of sourceStudents.rows) {
      const existing = await client.query(
        `SELECT id FROM enrollments WHERE student_id = $1 AND course_id = $2 AND status = 'active' LIMIT 1`,
        [student_id, targetCourseId]
      )
      if (existing.rows.length) { skipped++; continue }

      try {
        await client.query(
          `INSERT INTO enrollments (course_id, batch_id, student_id, status, course_plan_item_id)
           VALUES ($1, NULL, $2, 'active',
             (SELECT cpi.id FROM course_plan_items cpi
              JOIN course_plans p ON p.id = cpi.plan_id
              WHERE cpi.course_id = $1 AND p.is_active = TRUE
              ORDER BY cpi.sort_order ASC LIMIT 1))`,
          [targetCourseId, student_id]
        )
        await client.query(
          `INSERT INTO student_activity_logs (student_id, action, details, actor_user_id)
           VALUES ($1, 'enrolled_from_course_copy', $2::jsonb, $3)`,
          [student_id, JSON.stringify({ sourceCourseId, targetCourseId }), req.user.userId]
        )
        copied++
      } catch (err) {
        if (err.code === '23505') {
          skipped++
        } else {
          throw err
        }
      }
    }

    await client.query('COMMIT')
    res.status(201).json({ copied, skipped })
  } catch (error) {
    await client.query('ROLLBACK')
    next(error)
  } finally {
    client.release()
  }
}

// ── Enrollments grouped under their course plan ─────────────────────
// Returns every enrollment with its plan/year context, ordered plan-first.
export const getEnrollmentsByPlan = async (req, res, next) => {
  try {
    const planId = Number(req.query.planId || 0)
    const result = await query(
      `SELECT p.id AS plan_id, p.name AS plan_name, p.year, p.is_active,
              e.id AS enrollment_id, e.status, e.enrolled_at, e.completed_at,
              c.id AS course_id, c.title AS course_title, c.course_code,
              s.id AS student_id, u.full_name AS student_name, s.matric_number
       FROM enrollments e
       JOIN courses c ON c.id = e.course_id
       JOIN students s ON s.id = e.student_id
       JOIN users u ON u.id = s.user_id
       LEFT JOIN course_plan_items cpi ON cpi.id = e.course_plan_item_id
       LEFT JOIN course_plans p ON p.id = cpi.plan_id
       WHERE ($1 = 0 OR p.id = $1)
       ORDER BY p.year DESC NULLS LAST, cpi.sort_order ASC NULLS LAST, u.full_name ASC`,
      [planId]
    )
    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}

// Plans (name/year/active + enrollment counts) for the plan filter
export const listPlansForEnrollment = async (req, res, next) => {
  try {
    const result = await query(
      `SELECT p.id, p.name, p.year, p.is_active,
              (SELECT COUNT(*)::int FROM enrollments e
                JOIN course_plan_items cpi ON cpi.id = e.course_plan_item_id
                WHERE cpi.plan_id = p.id) AS enrollment_count
       FROM course_plans p
       ORDER BY p.year DESC, p.id DESC`
    )
    res.json(result.rows)
  } catch (error) {
    next(error)
  }
}
