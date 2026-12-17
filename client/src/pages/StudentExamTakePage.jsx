import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, CheckCircle2, Clock3, Save, BookOpen, ClipboardCheck, FolderOpen, GraduationCap } from 'lucide-react'
import AppShell from '../components/AppShell'
import apiClient from '../api/client'

const studentNavItems = [
  { label: 'My Course', to: '/student/course', icon: BookOpen },
  { label: 'Assessments', to: '/student/assessments', icon: ClipboardCheck },
  { label: 'Materials', to: '/student/materials', icon: FolderOpen },
  { label: 'Results', to: '/student/results', icon: GraduationCap },
]

export default function StudentExamTakePage() {
  const { examId } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [answers, setAnswers] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(null)
  const [secondsLeft, setSecondsLeft] = useState(null)
  const [saveState, setSaveState] = useState('idle')
  const [timedOut, setTimedOut] = useState(false)
  const autoSubmittedRef = useRef(false)
  const answersRef = useRef(answers)
  useEffect(() => { answersRef.current = answers }, [answers])

  const exam = data?.exam
  const isEssay = exam?.exam_type === 'essay'
  const hasTimer = (exam?.duration_minutes ?? 0) > 0

  const [confirming, setConfirming] = useState(false)
  const [currentIdx, setCurrentIdx] = useState(0)
  const total = data?.questions?.length || 0

  useEffect(() => {
    if (total > 0 && currentIdx >= total) setCurrentIdx(total - 1)
  }, [total, currentIdx])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await apiClient.get(`/exams/${examId}/take`)
      const payload = res.data
      setData(payload)
      const serverDraft = payload.draft_answers || {}
      const localKey = `exam-draft-auth:${examId}`
      let localDraft = {}
      try { localDraft = JSON.parse(localStorage.getItem(localKey) || '{}') || {} } catch { localDraft = {} }
      setAnswers({ ...localDraft, ...serverDraft })
      setSaveState(Object.keys(serverDraft).length ? 'saved' : 'idle')
      if (payload.already_submitted) setDone({ message: 'You have already submitted this exam.' })
      if (payload.remaining_seconds != null) setSecondsLeft(payload.remaining_seconds)
      setConfirming(!!payload.needs_confirmation)
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load exam')
    } finally {
      setLoading(false)
    }
  }, [examId])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (!data || !hasTimer || done) return
    if (secondsLeft == null) setSecondsLeft(data.remaining_seconds ?? (exam.duration_minutes * 60))
    const iv = setInterval(() => setSecondsLeft((s) => (s == null ? s : Math.max(0, s - 1))), 1000)
    return () => clearInterval(iv)
  }, [data, hasTimer, done, secondsLeft, exam])

  const fmtTime = (total) => `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`

  const saveDraft = useCallback(async (nextAnswers) => {
    if (!data || done || timedOut) return
    try {
      setSaveState('saving')
      localStorage.setItem(`exam-draft-auth:${examId}`, JSON.stringify(nextAnswers))
      await apiClient.post(`/exams/${examId}/save-draft`, { answers: nextAnswers })
      setSaveState('saved')
    } catch {
      setSaveState('error')
    }
  }, [data, done, timedOut, examId])

  useEffect(() => {
    if (!data || done) return
    const t = setTimeout(() => { saveDraft(answersRef.current) }, 1200)
    return () => clearTimeout(t)
  }, [answers, data, done, saveDraft])

  const doSubmit = useCallback(async (force = false) => {
    if (!data?.questions?.length) return
    const unanswered = data.questions.filter((q) => !String(answersRef.current[String(q.id)] ?? '').trim())
    if (unanswered.length && !force) { setError(`Please answer all questions (${unanswered.length} remaining)`); return }
    if (autoSubmittedRef.current) return
    autoSubmittedRef.current = true
    setSubmitting(true)
    setError('')
    try {
      const res = await apiClient.post(`/exams/${examId}/submit`, { answers: answersRef.current, auto: force })
      setDone(res.data)
      localStorage.removeItem(`exam-draft-auth:${examId}`)
    } catch (err) {
      autoSubmittedRef.current = false
      const msg = err?.response?.data?.message || 'Failed to submit exam'
      setTimedOut(err?.response?.status === 403 && /expired|time/i.test(msg))
      setError(msg)
    } finally {
      setSubmitting(false)
    }
  }, [data, examId])

  useEffect(() => {
    if (hasTimer && data && !done && !timedOut && secondsLeft === 0) doSubmit(true)
  }, [hasTimer, data, done, timedOut, secondsLeft, doSubmit])

  const setAnswer = (qid, value) => {
    setAnswers((prev) => ({ ...prev, [String(qid)]: value }))
    setSaveState('idle')
  }

  const progress = useMemo(() => {
    const total = data?.questions?.length || 0
    const answered = (data?.questions || []).filter((q) => String(answers[String(q.id)] ?? '').trim()).length
    return { answered, total }
  }, [data, answers])

  return (
    <AppShell title={exam?.title || 'Exam'} navItems={studentNavItems}>
      <div className="max-w-4xl mx-auto space-y-5">
        <button onClick={() => navigate('/student/assessments')} className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900"><ArrowLeft size={16} /> Back to assessments</button>

        {loading ? <div className="bg-white rounded-2xl border border-slate-200 p-8 text-slate-500">Loading exam…</div> : null}
        {error && !data ? <div className="bg-white rounded-2xl border border-rose-200 p-6 text-rose-700">{error}</div> : null}

        {data ? (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.14em] text-indigo-600">{exam.course_title} · {isEssay ? 'Essay Exam' : 'MCQ Exam'}</p>
                <h1 className="text-2xl font-extrabold text-slate-900 mt-1" style={{ fontFamily: 'var(--font-display)' }}>{exam.title}</h1>
                {exam.description ? <p className="text-sm text-slate-600 mt-2">{exam.description}</p> : null}
                <div className="flex items-center gap-3 mt-3">
                  {data.student?.profile_image_url ? (
                    <img src={data.student.profile_image_url} alt="" className="w-11 h-11 rounded-lg object-cover border border-slate-200 shrink-0" />
                  ) : null}
                  <p className="text-xs text-slate-500">Signed in as <span className="font-semibold text-slate-800">{data.student?.full_name || '—'}</span>{data.student?.matric_no ? ` (${data.student.matric_no})` : ''}{data.student?.email ? ` · ${data.student.email}` : ''}</p>
                </div>
              </div>
              {hasTimer ? (
                <div className={`rounded-xl border px-4 py-3 text-right ${secondsLeft != null && secondsLeft <= 60 ? 'border-rose-200 bg-rose-50' : secondsLeft != null && secondsLeft <= 300 ? 'border-amber-200 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500 flex items-center gap-1 justify-end"><Clock3 size={12} /> Time left</p>
                  <p className={`font-mono text-2xl font-bold ${secondsLeft != null && secondsLeft <= 60 ? 'text-rose-600 animate-pulse' : 'text-slate-900'}`}>{secondsLeft != null ? fmtTime(secondsLeft) : '—'}</p>
                </div>
              ) : <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">No time limit</div>}
            </div>

            <div className="grid sm:grid-cols-3 gap-3 text-sm">
              <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Course</p><p className="font-medium text-slate-900 mt-0.5">{exam.course_title || '—'}</p></div>
              <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Questions</p><p className="font-medium text-slate-900 mt-0.5">{total}</p></div>
              <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Duration</p><p className="font-medium text-slate-900 mt-0.5">{hasTimer ? `${exam.duration_minutes} min` : 'No time limit'}</p></div>
            </div>

            {confirming && !done ? (
              <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-5 space-y-4">
                <div>
                  <p className="font-semibold text-slate-900">Confirm your details before you start</p>
                  <p className="text-sm text-slate-600 mt-1">Make sure this is you. Once you start, the timer begins and keeps running until it ends, even if you close this page.</p>
                </div>
                <div className="flex items-center gap-4">
                  {data.student?.profile_image_url ? (
                    <img src={data.student.profile_image_url} alt="" className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0" />
                  ) : null}
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">{data.student?.full_name || '—'}</p>
                    <p className="text-xs text-slate-500">{data.student?.email || '—'}</p>
                  </div>
                </div>
                <div className="grid sm:grid-cols-3 gap-3 text-sm">
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Course</p><p className="font-medium text-slate-900 mt-0.5">{exam.course_title || '—'}</p></div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Questions</p><p className="font-medium text-slate-900 mt-0.5">{total}</p></div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Duration</p><p className="font-medium text-slate-900 mt-0.5">{hasTimer ? `${exam.duration_minutes} min` : 'No time limit'}</p></div>
                </div>
                <div className="grid sm:grid-cols-2 gap-3 text-sm">
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Full name</p><p className="font-medium text-slate-900 mt-0.5">{data.student?.full_name || '—'}</p></div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Matric / Student no.</p><p className="font-medium text-slate-900 mt-0.5">{data.student?.matric_no || '—'}</p></div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2 sm:col-span-2"><p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Email</p><p className="font-medium text-slate-900 mt-0.5">{data.student?.email || '—'}</p></div>
                </div>
                {hasTimer ? <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">Timed exam: {exam.duration_minutes} minutes. The timer starts when you click Start Exam.</p> : <p className="text-xs text-slate-500">You can submit only once. Your answers will auto-save.</p>}
                <button type="button" onClick={async () => { try { const res = await apiClient.post(`/exams/${examId}/start`); setConfirming(false); setCurrentIdx(0); if (res.data?.remaining_seconds != null) setSecondsLeft(res.data.remaining_seconds); if (res.data?.started_at) setData((p) => ({ ...p, started_at: res.data.started_at, remaining_seconds: res.data.remaining_seconds })); } catch (e) { setError(e?.response?.data?.message || 'Could not start exam') } }} className="w-full sm:w-auto bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl px-5 py-3 text-sm font-semibold">Start Exam</button>
              </div>
            ) : null}

            {done ? (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-6 text-center">
                <CheckCircle2 className="mx-auto text-emerald-600 mb-2" />
                <p className="font-semibold text-emerald-800">Exam submitted</p>
                <p className="text-sm text-emerald-700 mt-1">{done.message || 'Your answers were submitted successfully.'}</p>
              </div>
            ) : !confirming ? (
              <form onSubmit={(e) => { e.preventDefault(); doSubmit(false) }} className="space-y-5">
                <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 text-sm">
                  <span className="text-slate-600">{progress.answered}/{progress.total} answered</span>
                  <span className="text-xs flex items-center gap-1.5">
                    <Save size={13} className="text-slate-400" />
                    {saveState === 'saving' ? <span className="text-slate-500">Saving draft…</span> : saveState === 'saved' ? <span className="text-emerald-600">Draft saved</span> : saveState === 'error' ? <span className="text-amber-600">Offline — kept on this device</span> : <span className="text-slate-400">Autosave on</span>}
                  </span>
                </div>

                {/* Question navigator — all question numbers */}
                <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Questions</p>
                  <div className="flex flex-wrap gap-2">
                    {(data.questions || []).map((q, idx) => (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => setCurrentIdx(idx)}
                        className={`h-9 w-9 rounded-lg border text-xs font-semibold transition-colors ${currentIdx === idx ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:bg-indigo-50'}`}
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Current question — one at a time */}
                {(() => {
                  const q = (data.questions || [])[currentIdx]
                  if (!q) return null
                  return (
                    <div key={q.id} className="border border-slate-200 rounded-xl p-4 sm:p-6 space-y-3">
                      <p className="text-sm font-semibold text-slate-900"><span className="text-slate-400 mr-2">Q{currentIdx + 1}.</span>{q.question_text}</p>
                      {isEssay ? (
                        <textarea className="w-full min-h-[150px] border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none" placeholder="Type your answer here..." value={answers[String(q.id)] || ''} onChange={(e) => setAnswer(q.id, e.target.value)} disabled={timedOut} />
                      ) : (
                        <div className="space-y-2">
                          {(q.options || []).map((opt) => {
                            const selected = String(answers[String(q.id)] ?? '') === opt.key
                            return (
                              <button key={opt.key} type="button" onClick={() => setAnswer(q.id, opt.key)} disabled={timedOut}
                                className={`w-full text-left rounded-xl border px-3 py-2.5 text-sm transition-all flex items-start gap-3 ${selected ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'border-slate-200 bg-white hover:border-indigo-300'}`}>
                                <span className={`shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold ${selected ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{opt.key}</span>
                                <span className="pt-1">{opt.label}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* Previous / Next */}
                <div className="flex items-center justify-between gap-3">
                  <button type="button" disabled={currentIdx <= 0} onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))} className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">Previous</button>
                  <span className="text-xs text-slate-400">Question {currentIdx + 1} of {total}</span>
                  <button type="button" disabled={currentIdx >= total - 1} onClick={() => setCurrentIdx((i) => Math.min(total - 1, i + 1))} className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">Next</button>
                </div>


                {error ? <p className="text-sm text-rose-600">{error}</p> : null}
                <button type="submit" disabled={submitting || timedOut || (hasTimer && secondsLeft === 0)} className="w-full bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-50">
                  {timedOut ? 'Time is up' : submitting ? 'Submitting…' : 'Submit Exam'}
                </button>
                <p className="text-xs text-center text-slate-400">{hasTimer ? 'Your answers auto-save. If you close this page or lose network, sign back in and continue before time runs out. The exam auto-submits when time is up.' : 'Your answers auto-save. You can close this page and continue later. You can only submit once.'}</p>
              </form>
            ) : null}
          </div>
        ) : null}
      </div>
    </AppShell>
  )
}
