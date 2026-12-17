import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ChevronRight, UserPlus, Layers, Users, GraduationCap, Search, Sparkles, BookOpen, Filter } from 'lucide-react'
import AppShell from '../components/AppShell'
import Card from '../components/ui/Card'
import Badge from '../components/ui/Badge'
import apiClient from '../api/client'
import { lecturerNavGroups } from '../constants/lecturerNav'
import { fmtDate, fmtDateRange } from '../utils/formatDate'

const COHORT_STATUS_META = {
  active: { label: 'Active', tone: 'emerald' },
  upcoming: { label: 'Upcoming', tone: 'sky' },
  completed: { label: 'Completed', tone: 'slate' },
}

const CANDIDATE_REASON_META = {
  retake_failed: { label: 'Retake (Failed)', tone: 'rose' },
  rejoin_withdrawn: { label: 'Rejoin (Withdrawn)', tone: 'amber' },
  new_candidate: { label: 'New Candidate', tone: 'sky' },
}

const CANDIDATE_REASON_ORDER = ['retake_failed', 'rejoin_withdrawn', 'new_candidate']

const STUDENT_STATUS_TONE = {
  active: 'emerald',
  completed: 'sky',
  failed: 'rose',
}

export default function EnrollmentPage() {
  const [courses, setCourses] = useState([])
  const [selectedCourseId, setSelectedCourseId] = useState(null)
  const [currentCourseId, setCurrentCourseId] = useState(null)
  const [cohorts, setCohorts] = useState([])
  const [selectedCohortId, setSelectedCohortId] = useState(null)
  const [courseEnrollments, setCourseEnrollments] = useState([])
  const [candidateStudents, setCandidateStudents] = useState([])
  const [candidateCountsByCohort, setCandidateCountsByCohort] = useState({})
  const [collapsedCandidateGroups, setCollapsedCandidateGroups] = useState({})
  const [selectedEnroll, setSelectedEnroll] = useState({})

  const [enrollSearch, setEnrollSearch] = useState('')
  const [notice, setNotice] = useState('')

  // "By Plan" view — enrollments grouped under their course plan
  const [enrollView, setEnrollView] = useState('course')
  const [planList, setPlanList] = useState([])
  const [planRows, setPlanRows] = useState([])
  const [planLoading, setPlanLoading] = useState(false)
  const [planFilter, setPlanFilter] = useState(0)

  const notify = (msg) => {
    setNotice(msg)
    setTimeout(() => setNotice(''), 3000)
  }

  const loadPlanView = async (planId = 0) => {
    setPlanLoading(true)
    try {
      const [plansRes, rowsRes] = await Promise.all([
        apiClient.get('/enrollments/plans').catch(() => ({ data: [] })),
        apiClient.get(`/enrollments/by-plan${planId ? `?planId=${planId}` : ''}`),
      ])
      setPlanList(plansRes.data || [])
      setPlanRows(rowsRes.data || [])
    } catch {
      setPlanRows([])
    } finally {
      setPlanLoading(false)
    }
  }

  const switchEnrollView = (view) => {
    setEnrollView(view)
    if (view === 'plan') loadPlanView(planFilter)
  }

  const getReasonCounts = (list) => {
    const counts = { retake_failed: 0, rejoin_withdrawn: 0, new_candidate: 0, total: 0 }
    for (const student of list || []) {
      const key = counts[student.enrollment_reason] !== undefined ? student.enrollment_reason : 'new_candidate'
      counts[key] += 1
      counts.total += 1
    }
    return counts
  }

  const toggleCandidateGroup = (cohortId, reasonKey) => {
    const key = `${cohortId}:${reasonKey}`
    setCollapsedCandidateGroups((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const isSelected = (studentId) => Boolean(selectedEnroll[studentId])
  const toggleSelectStudent = (studentId) => {
    setSelectedEnroll((prev) => ({ ...prev, [studentId]: !prev[studentId] }))
  }
  const selectedEnrollIds = Object.keys(selectedEnroll)
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id))

  const loadCourses = async () => {
    const res = await apiClient.get('/courses')
    setCourses(res.data)
    const current = res.data.find((c) => c.is_current)
    if (current) {
      setCurrentCourseId(current.id)
      setSelectedCourseId((prev) => prev ?? current.id)
    } else if (res.data.length) {
      setSelectedCourseId((prev) => prev ?? res.data[0].id)
    }
  }

  const loadCohorts = async () => {
    const res = await apiClient.get('/cohorts')
    setCohorts(res.data)
    if (res.data.length) {
      setSelectedCohortId((prev) => {
        const exists = res.data.some((c) => Number(c.id) === Number(prev))
        if (exists) return prev
        const active = res.data.find((c) => c.status === 'active')
        return (active ?? res.data[0]).id
      })
    }
  }

  const loadCourseEnrollments = async (courseId) => {
    if (!courseId) { setCourseEnrollments([]); return }
    try {
      const res = await apiClient.get(`/enrollments/course/${courseId}`)
      setCourseEnrollments(res.data)
    } catch {
      setCourseEnrollments([])
    }
  }

  const loadCandidateStudents = async (courseId, cohortId) => {
    if (!courseId || !cohortId) { setCandidateStudents([]); return }
    try {
      const res = await apiClient.get(`/enrollments/candidates?courseId=${courseId}&cohortId=${cohortId}`)
      setCandidateStudents(res.data)
      setCandidateCountsByCohort((prev) => ({ ...prev, [cohortId]: getReasonCounts(res.data) }))
    } catch (err) {
      notify(err?.response?.data?.message || 'Failed to load eligible students')
      setCandidateStudents([])
    }
  }

  useEffect(() => { loadCourses() }, [])
  useEffect(() => { loadCohorts() }, [])

  useEffect(() => {
    if (selectedCourseId) loadCourseEnrollments(selectedCourseId)
  }, [selectedCourseId])

  useEffect(() => {
    if (selectedCourseId && selectedCohortId) {
      loadCandidateStudents(selectedCourseId, selectedCohortId)
    }
  }, [selectedCourseId, selectedCohortId])

  // Pre-load candidate counts for all cohorts
  useEffect(() => {
    if (!selectedCourseId || !cohorts.length) return
    let cancelled = false
    const loadAll = async () => {
      const results = await Promise.allSettled(
        cohorts.map((cohort) =>
          apiClient
            .get(`/enrollments/candidates?courseId=${selectedCourseId}&cohortId=${cohort.id}`)
            .then((res) => ({ cohortId: cohort.id, rows: res.data }))
        )
      )
      if (cancelled) return
      const nextCounts = {}
      for (const item of results) {
        if (item.status === 'fulfilled') {
          nextCounts[item.value.cohortId] = getReasonCounts(item.value.rows)
        }
      }
      setCandidateCountsByCohort(nextCounts)
    }
    loadAll()
    return () => { cancelled = true }
  }, [selectedCourseId, cohorts])

  const filteredCandidates = useMemo(() => {
    const search = enrollSearch.toLowerCase()
    const matches = (value) => {
      const v = typeof value === 'string' ? value.toLowerCase() : ''
      return v.includes(search)
    }
    return candidateStudents.filter(
      (s) =>
        (s.full_name || '').toLowerCase().includes(search) ||
        matches(s.matric_no) ||
        matches(s.email)
    )
  }, [candidateStudents, enrollSearch])

  const groupedCandidates = useMemo(() => {
    const groups = { retake_failed: [], rejoin_withdrawn: [], new_candidate: [] }
    for (const c of filteredCandidates) {
      const key = groups[c.enrollment_reason] !== undefined ? c.enrollment_reason : 'new_candidate'
      groups[key].push(c)
    }
    return groups
  }, [filteredCandidates])

  const enrollStudent = async (studentId) => {
    try {
      // Enroll into the selected batch when one is selected (this view is
      // "manage enrollments by batch"); otherwise fall back to course.
      if (selectedCohortId) {
        await apiClient.post('/enrollments', { studentId, batchId: Number(selectedCohortId) })
      } else {
        await apiClient.post('/enrollments/enroll', { studentId, courseId: Number(selectedCourseId) })
      }
      await loadCourseEnrollments(selectedCourseId)
      await loadCandidateStudents(selectedCourseId, selectedCohortId)
      setSelectedEnroll((prev) => {
        const next = { ...prev }
        delete next[studentId]
        return next
      })
      notify('Student enrolled successfully')
    } catch (err) {
      notify(err?.response?.data?.message || 'Enrollment failed')
    }
  }

  const enrollSelected = async (ids) => {
    const unique = [...new Set(ids.map((id) => String(id)).filter(Boolean))]
    if (!unique.length) return
    try {
      // Enroll into the selected batch when one is selected (this view is
      // "manage enrollments by batch"); otherwise fall back to course.
      if (selectedCohortId) {
        await apiClient.post('/enrollments/enroll-bulk', {
          courseId: Number(selectedCourseId),
          studentIds: unique.map(Number),
          batchId: Number(selectedCohortId),
        })
      } else {
        await apiClient.post('/enrollments/enroll-bulk', { courseId: Number(selectedCourseId), studentIds: unique.map(Number) })
      }
      await loadCourseEnrollments(selectedCourseId)
      await loadCandidateStudents(selectedCourseId, selectedCohortId)
      setSelectedEnroll({})
      notify(`${unique.length} student(s) enrolled`)
    } catch (err) {
      notify(err?.response?.data?.message || 'Enrollment failed')
    }
  }

  const selectedCourse = courses.find((c) => c.id === selectedCourseId)

  // bento stats
  const totalEnrolledAll = courseEnrollments.length
  const totalEligibleAll = useMemo(() => Object.values(candidateCountsByCohort).reduce((sum, c) => sum + (c?.total || 0), 0), [candidateCountsByCohort])
  const totalRetakeAll = useMemo(() => Object.values(candidateCountsByCohort).reduce((sum, c) => sum + (c?.retake_failed || 0), 0), [candidateCountsByCohort])
  const totalNewAll = useMemo(() => Object.values(candidateCountsByCohort).reduce((sum, c) => sum + (c?.new_candidate || 0), 0), [candidateCountsByCohort])

  return (
    <AppShell groups={lecturerNavGroups}>
      {notice ? (
        <div className="fixed top-4 right-4 z-50 bg-slate-900 text-white rounded-xl px-4 py-3 shadow-lg text-sm border border-white/10">
          {notice}
        </div>
      ) : null}

      <div className="flex-1 min-h-0 flex flex-col gap-4 overflow-hidden">
        <div className="shrink-0 flex items-center justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-2xl md:text-[30px] font-extrabold tracking-[-0.04em] text-slate-900 leading-none">Enrollment</h1>
            <p className="text-[13px] text-slate-500 mt-1 font-sans">{enrollView === 'plan' ? 'Enrollments grouped under their course plan' : 'Manage course enrollments by batch'}</p>
          </div>
          <div className="flex items-center gap-1 rounded-2xl bg-slate-100 p-1 shrink-0">
            <button
              type="button"
              onClick={() => switchEnrollView('course')}
              className={`rounded-xl px-4 py-2 text-sm font-semibold transition ${enrollView === 'course' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              By Course
            </button>
            <button
              type="button"
              onClick={() => switchEnrollView('plan')}
              className={`rounded-xl px-4 py-2 text-sm font-semibold transition ${enrollView === 'plan' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              By Plan
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-auto flex flex-col gap-4 pr-1 pb-2 [scrollbar-width:thin]">
          {enrollView === 'plan' ? (
            <>
              {/* Plan filter chips */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => { setPlanFilter(0); loadPlanView(0) }}
                  className={`rounded-full px-4 py-1.5 text-xs font-semibold border transition ${planFilter === 0 ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'}`}
                >
                  All plans
                </button>
                {planList.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => { setPlanFilter(p.id); loadPlanView(p.id) }}
                    className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold border transition ${planFilter === p.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200 hover:border-slate-400'}`}
                  >
                    {p.name} · {p.year}
                    {p.is_active ? <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="Active plan" /> : null}
                    <span className="text-slate-400 font-medium">{p.enrollment_count}</span>
                  </button>
                ))}
              </div>

              {planLoading ? (
                <Card className="!rounded-[24px] text-center py-12">
                  <p className="text-sm text-slate-400">Loading plan enrollments…</p>
                </Card>
              ) : planRows.length === 0 ? (
                <Card className="!rounded-[24px] text-center py-12">
                  <div className="mx-auto h-12 w-12 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 mb-3">
                    <Layers size={20} />
                  </div>
                  <p className="text-sm font-semibold text-slate-900">No plan-anchored enrollments</p>
                  <p className="text-sm text-slate-500 mt-1">New enrollments are automatically anchored to the active course plan.</p>
                </Card>
              ) : (
                (() => {
                  // Group rows: anchored by plan/year, unanchored into its own bucket
                  const planGroups = []
                  const unanchored = []
                  const byPlan = new Map()
                  for (const row of planRows) {
                    if (!row.plan_id) { unanchored.push(row); continue }
                    if (!byPlan.has(row.plan_id)) {
                      byPlan.set(row.plan_id, {
                        plan_id: row.plan_id,
                        plan_name: row.plan_name,
                        year: row.year,
                        is_active: row.is_active,
                        courses: new Map(),
                      })
                      planGroups.push(byPlan.get(row.plan_id))
                    }
                    const group = byPlan.get(row.plan_id)
                    if (!group.courses.has(row.course_id)) {
                      group.courses.set(row.course_id, { course_id: row.course_id, course_title: row.course_title, course_code: row.course_code, students: [] })
                    }
                    group.courses.get(row.course_id).students.push(row)
                  }

                  const renderStudentRow = (row) => (
                    <div key={row.enrollment_id} className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl hover:bg-slate-50">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-800 truncate">{row.student_name}</p>
                        <p className="text-xs text-slate-400">{row.matric_number || '—'}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Badge tone={row.status === 'active' ? 'emerald' : row.status === 'completed' ? 'sky' : 'slate'} dot>{row.status}</Badge>
                        <span className="text-xs text-slate-400 hidden sm:inline">{row.enrolled_at ? fmtDate(row.enrolled_at) : ''}</span>
                      </div>
                    </div>
                  )

                  return (
                    <>
                      {planGroups.map((group) => (
                        <div key={group.plan_id} className="card card-hover p-5 flex flex-col gap-3">
                          <div className="flex items-center justify-between gap-3">
                            <div>
                              <h2 className="font-display text-lg font-bold text-slate-900">{group.plan_name}</h2>
                              <p className="text-xs text-slate-500 mt-0.5">{group.year} · {group.courses.size} course(s)</p>
                            </div>
                            {group.is_active ? <Badge tone="emerald" dot>Active plan</Badge> : <Badge tone="slate" dot>Inactive</Badge>}
                          </div>
                          <div className="flex flex-col gap-3">
                            {[...group.courses.values()].map((courseGroup) => (
                              <div key={courseGroup.course_id} className="rounded-2xl border border-slate-100 overflow-hidden">
                                <div className="flex items-center justify-between gap-2 px-3 py-2 bg-slate-50/70">
                                  <p className="text-sm font-semibold text-slate-700">
                                    {courseGroup.course_code ? `${courseGroup.course_code} — ` : ''}{courseGroup.course_title}
                                  </p>
                                  <span className="text-xs font-medium text-slate-400">{courseGroup.students.length}</span>
                                </div>
                                <div className="p-1.5">
                                  {courseGroup.students
                                    .slice()
                                    .sort((a, b) => (a.student_name || '').localeCompare(b.student_name || ''))
                                    .map(renderStudentRow)}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                      {unanchored.length > 0 && (
                        <div className="card card-hover p-5 flex flex-col gap-3">
                          <div>
                            <h2 className="font-display text-lg font-bold text-slate-900">Unanchored</h2>
                            <p className="text-xs text-slate-500 mt-0.5">Older enrollments created before plan anchoring</p>
                          </div>
                          <div className="rounded-2xl border border-slate-100 overflow-hidden">
                            <div className="p-1.5 grid grid-cols-1 md:grid-cols-2 gap-1">
                              {unanchored.slice().sort((a, b) => (a.student_name || '').localeCompare(b.student_name || '')).map(renderStudentRow)}
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  )
                })()
              )}
            </>
          ) : selectedCourse ? (
            <>
              {/* Compact course selector — clean filter bar */}
              <div className="card card-hover p-5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 min-w-0 flex-1">
                  <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-bold tracking-widest uppercase text-slate-500 shrink-0">
                    <BookOpen size={12} className="text-indigo-500" /> Course
                  </span>
                  <select
                    className="select rounded-xl min-w-[240px] flex-1 max-w-[420px] text-sm font-semibold"
                    value={selectedCourseId ?? ''}
                    onChange={(e) => setSelectedCourseId(Number(e.target.value))}
                  >
                    {courses.map((course) => (
                      <option key={course.id} value={course.id}>
                        {course.is_current ? '★ ' : ''}{course.course_code ? `${course.course_code} — ` : ''}{course.title}
                      </option>
                    ))}
                  </select>
                  {selectedCourse.is_current ? (
                    <Badge tone="emerald" dot>Current</Badge>
                  ) : (
                    <Badge tone="slate" dot>Past</Badge>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedCourse.class_day ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-white border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700">
                      <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" /> {selectedCourse.class_day}
                    </span>
                  ) : null}
                  <span className="inline-flex items-center rounded-full bg-indigo-50 border border-indigo-100 px-3 py-1 text-xs font-bold text-indigo-700">
                    {selectedCourse.duration_weeks} weeks
                  </span>
                  {selectedCourse.start_date ? (
                    <span className="text-xs font-medium text-slate-500">Starts {fmtDate(selectedCourse.start_date)}</span>
                  ) : null}
                  {!currentCourseId ? (
                    <span className="text-xs font-semibold text-amber-600 bg-amber-50 border border-amber-200 rounded-full px-2.5 py-1">No course is marked as current yet.</span>
                  ) : null}
                </div>
              </div>

              {/* BENTO STATS STRIP */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <Card value={cohorts.length} title="Batches" icon={<Layers size={18} />} accent="gold" className="card-hover !rounded-[24px]" hint={`${cohorts.filter(c=>c.status==='active').length} active`} />
                <Card value={totalEnrolledAll} title="Enrolled in course" icon={<Users size={18} />} accent="gold" className="card-hover !rounded-[24px]" hint={selectedCourse.title} />
                <Card value={totalEligibleAll} title="Eligible now" icon={<UserPlus size={18} />} accent="gold" className="card-hover !rounded-[24px]" hint="Across all batches" />
                <Card value={totalNewAll} title="New candidates" icon={<Sparkles size={18} />} accent="gold" className="card-hover !rounded-[24px]" hint="Never took course" />
              </div>

              {cohorts.length === 0 ? (
                <Card className="!rounded-[24px] text-center py-10">
                  <p className="text-sm text-slate-400">No batches found. Add batches from the Batches section.</p>
                </Card>
              ) : null}

              {/* COHORT BENTO ACCORDIONS */}
              <div className="space-y-4">
                {cohorts.map((cohort) => {
                  const isExpanded = Number(selectedCohortId) === Number(cohort.id)
                  const enrolledInCohort = courseEnrollments.filter(
                    (e) => Number(e.cohort_id) === Number(cohort.id)
                  )
                  const candidateCounts = candidateCountsByCohort[cohort.id] || null
                  const statusMeta = COHORT_STATUS_META[cohort.status] || { label: cohort.status, tone: 'slate' }

                  return (
                    <div key={cohort.id} className={`card card-hover overflow-hidden !rounded-[24px] transition-all ${isExpanded ? 'ring-1 ring-indigo-200 shadow-md' : ''}`}>
                      {/* Cohort header — indigo bento */}
                      <button
                        type="button"
                        className={`w-full flex items-center justify-between gap-3 px-5 py-4 text-left transition-colors ${isExpanded ? 'bg-indigo-50/60' : 'hover:bg-slate-50'}`}
                        onClick={() => setSelectedCohortId(isExpanded ? null : cohort.id)}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className={`h-8 w-8 rounded-xl flex items-center justify-center shrink-0 border transition-colors ${isExpanded ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-white text-slate-500 border-slate-200'}`}>
                            {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                          </span>
                          <div className="min-w-0">
                            <p className="font-display text-[15px] font-bold tracking-tight text-slate-900 truncate">{cohort.name}</p>
                            <p className="text-xs font-medium text-slate-500 mt-0.5 font-mono">
                              {fmtDateRange(cohort.start_date, cohort.end_date)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-white border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600">
                            <Users size={12} className="text-indigo-500" /> {cohort.student_count ?? 0} in batch
                          </span>
                          <Badge tone={statusMeta.tone} dot>{statusMeta.label}</Badge>
                        </div>
                      </button>

                      {/* Candidate count chips — indigo bento pills */}
                      <div className="px-5 pb-3.5 flex flex-wrap gap-2 border-b border-slate-100 bg-white">
                        <Badge tone="gold" className="!bg-indigo-600 !text-white !border-indigo-600">Enrolled: {enrolledInCohort.length}</Badge>
                        <Badge tone="slate">Eligible: {candidateCounts?.total ?? '…'}</Badge>
                        <Badge tone="rose">Retake: {candidateCounts?.retake_failed ?? '…'}</Badge>
                        <Badge tone="amber">Rejoin: {candidateCounts?.rejoin_withdrawn ?? '…'}</Badge>
                        <Badge tone="sky">New: {candidateCounts?.new_candidate ?? '…'}</Badge>
                      </div>

                      {/* Expanded content — bento split */}
                      {isExpanded ? (
                        <div className="p-5 bg-[#F8FAFC]">
                          <div className="grid lg:grid-cols-[1.15fr_0.85fr] gap-4 items-start">
                            {/* Enrolled students — data-table indigo */}
                            <div className="card !rounded-[16px] overflow-hidden border-slate-200">
                              <div className="px-5 py-4 flex items-center justify-between bg-white border-b border-slate-200">
                                <h4 className="font-display text-sm font-bold tracking-tight text-slate-900 flex items-center gap-2">
                                  <span className="h-7 w-7 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100 flex items-center justify-center"><GraduationCap size={14} /></span>
                                  Enrolled in {selectedCourse.title}
                                </h4>
                                <Badge tone="emerald">{enrolledInCohort.length}</Badge>
                              </div>
                              {enrolledInCohort.length > 0 ? (
                                <div className="overflow-auto max-h-[320px]">
                                  <table className="data-table w-full text-sm">
                                    <thead>
                                      <tr>
                                        <th>Name</th>
                                        <th>Matric</th>
                                        <th>Status</th>
                                        <th>Result</th>
                                        <th>Score</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {enrolledInCohort.map((s) => (
                                        <tr key={s.id}>
                                          <td className="py-2">
                                            <Link
                                              to={`/lecturer/students/${s.student_id}`}
                                              className="font-semibold text-slate-900 hover:text-indigo-600 hover:underline"
                                            >
                                              {s.full_name}
                                            </Link>
                                          </td>
                                          <td className="font-mono text-xs text-slate-600">{s.matric_no}</td>
                                          <td>
                                            <Badge tone={STUDENT_STATUS_TONE[s.status] || 'slate'} dot>{s.status}</Badge>
                                          </td>
                                          <td className="text-xs font-medium">{s.result_status || '—'}</td>
                                          <td className="font-mono text-xs">{s.score ?? '—'}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              ) : (
                                <p className="text-sm text-slate-400 px-4 py-8 text-center">No students from this batch enrolled in this course yet.</p>
                              )}
                            </div>

                            {/* Eligible — search + grouped */}
                            <div className="card !rounded-[16px] overflow-hidden border-slate-200">
                              <div className="px-5 py-4 bg-white border-b border-slate-200 space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                  <h4 className="font-display text-sm font-bold tracking-tight text-slate-900 flex items-center gap-2">
                                    <span className="h-7 w-7 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-100 flex items-center justify-center"><Filter size={14} /></span>
                                    Eligible from this Batch
                                  </h4>
                                  <Badge tone="gold">{candidateStudents.length}</Badge>
                                </div>
                                <div className="relative">
                                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                  <input
                                    className="input w-full !rounded-xl !bg-slate-50 !border-slate-200 pl-9 pr-3 py-2.5 text-sm focus:!bg-white"
                                    placeholder="Search by name, matric, or email…"
                                    value={enrollSearch}
                                    onChange={(e) => setEnrollSearch(e.target.value)}
                                  />
                                </div>
                              </div>

                              <div className="border-t border-slate-200 max-h-[320px] overflow-y-auto bg-white">
                                {CANDIDATE_REASON_ORDER.map((reasonKey) => {
                                  const group = groupedCandidates[reasonKey]
                                  if (!group?.length) return null
                                  const meta = CANDIDATE_REASON_META[reasonKey]
                                  const isCollapsed = Boolean(collapsedCandidateGroups[`${cohort.id}:${reasonKey}`])

                                  return (
                                    <div key={reasonKey} className="border-b border-slate-100 last:border-0">
                                      <button
                                        type="button"
                                        className="w-full sticky top-0 z-10 bg-slate-50/95 backdrop-blur border-b border-slate-100 px-3 py-2 flex items-center justify-between hover:bg-indigo-50/70 transition-colors"
                                        onClick={() => toggleCandidateGroup(cohort.id, reasonKey)}
                                      >
                                        <span className="text-xs font-bold tracking-wide uppercase text-slate-600 flex items-center gap-2">
                                          <span className={`h-1.5 w-1.5 rounded-full ${meta.tone === 'rose' ? 'bg-rose-500' : meta.tone === 'amber' ? 'bg-amber-500' : 'bg-sky-500'}`} />
                                          {meta.label} ({group.length})
                                        </span>
                                        {isCollapsed
                                          ? <ChevronRight size={14} className="text-slate-400" />
                                          : <ChevronDown size={14} className="text-indigo-500" />}
                                      </button>
                                      {!isCollapsed ? group.map((s) => {
                                        const sel = isSelected(s.id)
                                        return (
                                          <div
                                            key={s.id}
                                            onClick={() => toggleSelectStudent(s.id)}
                                            className={`flex items-center justify-between gap-2 px-3 py-2.5 transition-colors cursor-pointer ${sel ? 'bg-indigo-50/70' : 'hover:bg-indigo-50/60'} border-b border-slate-50 last:border-0`}
                                          >
                                            <div className="min-w-0 flex-1 flex items-center gap-2">
                                              <span className={`h-4 w-4 shrink-0 rounded border flex items-center justify-center ${sel ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 bg-white'}`}>
                                                {sel ? '✓' : ''}
                                              </span>
                                              <span className="text-sm font-semibold text-slate-900 truncate">{s.full_name}</span>
                                              <span className="text-xs font-mono text-slate-500">{s.matric_no || '—'}</span>
                                              <Badge tone={meta.tone} className="ml-2 !text-[10px] hidden sm:inline-flex">{meta.label}</Badge>
                                            </div>
                                            <button
                                              type="button"
                                              onClick={(e) => { e.stopPropagation(); enrollStudent(s.id) }}
                                              className="btn btn-primary btn-sm lift shrink-0 !rounded-full !px-3.5"
                                            >
                                              Enroll
                                            </button>
                                          </div>
                                        )
                                      }) : null}
                                    </div>
                                  )
                                })}
                                {selectedEnrollIds.length > 0 ? (
                                  <div className="px-3 py-3 border-t border-slate-200 bg-white flex items-center justify-between gap-3">
                                    <span className="text-xs font-medium text-slate-600">{selectedEnrollIds.length} selected</span>
                                    <div className="flex items-center gap-2">
                                      <button type="button" onClick={() => setSelectedEnroll({})} className="btn btn-ghost btn-sm">Clear</button>
                                      <button type="button" onClick={() => enrollSelected(selectedEnrollIds)} className="btn btn-primary btn-sm">Enroll selected</button>
                                    </div>
                                  </div>
                                ) : null}
                                {filteredCandidates.length === 0 ? (
                                  <p className="text-sm text-slate-400 p-4 text-center">
                                    {candidateStudents.length === 0
                                      ? 'All students in this batch are already enrolled or have passed this course.'
                                      : 'No students match your search.'}
                                  </p>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </>
          ) : (
            <Card className="!rounded-[24px] text-center py-12 card-hover">
              <div className="mx-auto h-12 w-12 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 mb-3">
                <BookOpen size={20} />
              </div>
              <p className="text-sm font-semibold text-slate-900">No courses available</p>
              <p className="text-sm text-slate-500 mt-1">Create a course in the Courses section first.</p>
            </Card>
          )}
        </div>
      </div>
    </AppShell>
  )
}
