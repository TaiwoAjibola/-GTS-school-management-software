import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import apiClient from '../api/client'
import gtsLogo from '../assets/logo/gts logo.svg'

export default function PublicQuizPage() {
  const { token } = useParams()
  const [meta, setMeta] = useState(null)
  const [accessCode, setAccessCode] = useState('')
  const [quiz, setQuiz] = useState(null)
  const [started, setStarted] = useState(false)
  const [starting, setStarting] = useState(false)
  const [currentIdx, setCurrentIdx] = useState(0)
  const [answers, setAnswers] = useState({})
  const [loading, setLoading] = useState(true)
  const [unlocking, setUnlocking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)
  const [secondsLeft, setSecondsLeft] = useState(null)
  const [timedOut, setTimedOut] = useState(false)
  const [saveState, setSaveState] = useState('idle') // idle|saving|saved|error
  const autoSubmittedRef = useRef(false)
  const answersRef = useRef(answers)
  useEffect(() => { answersRef.current = answers }, [answers])

  const total = quiz?.questions?.length || 0
  const examType = quiz?.exam_type || meta?.exam_type || 'mcq'
  const isEssay = examType === 'essay'
  const hasTimer = (quiz?.duration_minutes ?? meta?.duration_minutes) != null && (quiz?.duration_minutes ?? meta?.duration_minutes) > 0

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        setLoading(true)
        const res = await apiClient.get(`/exams/public/${token}`)
        if (!cancelled) setMeta(res.data)
      } catch (err) {
        if (!cancelled) setError(err?.response?.data?.message || 'Exam not found')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [token])

  useEffect(() => {
    if (!quiz || !hasTimer || !started) return
    if (secondsLeft == null) setSecondsLeft(quiz.remaining_seconds ?? quiz.duration_minutes * 60)
    const iv = setInterval(() => {
      setSecondsLeft((s) => (s == null ? s : Math.max(0, s - 1)))
    }, 1000)
    return () => clearInterval(iv)
  }, [quiz, hasTimer, started, secondsLeft])

  const fmtTime = (total) => {
    const m = Math.floor(total / 60)
    const s = total % 60
    return `${m}:${String(s).padStart(2, '0')}`
  }

  const saveDraft = useCallback(async (nextAnswers) => {
    if (!quiz || done || timedOut) return
    try {
      setSaveState('saving')
      localStorage.setItem(`exam-draft:${token}:${accessCode.trim().toUpperCase()}`, JSON.stringify(nextAnswers))
      await apiClient.post(`/exams/public/${token}/save-draft`, { accessCode: accessCode.trim(), answers: nextAnswers })
      setSaveState('saved')
    } catch {
      setSaveState('error')
    }
  }, [quiz, done, timedOut, token, accessCode])

  // Debounced autosave
  useEffect(() => {
    if (!quiz || done) return
    const t = setTimeout(() => { saveDraft(answersRef.current) }, 1200)
    return () => clearTimeout(t)
  }, [answers, quiz, done, saveDraft])

  const doSubmit = useCallback(async (force = false) => {
    if (!quiz?.questions?.length) return
    const unanswered = quiz.questions.filter((q) => {
      const v = answersRef.current[q.id] ?? answersRef.current[String(q.id)]
      return !String(v ?? '').trim()
    })
    if (unanswered.length && !force) {
      setError(`Please answer all questions (${unanswered.length} remaining)`)
      return
    }
    if (autoSubmittedRef.current) return
    autoSubmittedRef.current = true
    setSubmitting(true)
    setError('')
    try {
      const res = await apiClient.post(`/exams/public/${token}/submit`, {
        accessCode: accessCode.trim(),
        answers: answersRef.current,
        auto: force,
      })
      setDone(res.data)
      setQuiz(null)
      localStorage.removeItem(`exam-draft:${token}:${accessCode.trim().toUpperCase()}`)
    } catch (err) {
      autoSubmittedRef.current = false
      const msg = err?.response?.data?.message || 'Failed to submit exam'
      setTimedOut(err?.response?.status === 403 && /expired|time/i.test(msg))
      setError(msg)
    } finally {
      setSubmitting(false)
    }
  }, [quiz, token, accessCode])

  useEffect(() => {
    if (hasTimer && quiz && secondsLeft === 0 && !done && !timedOut) {
      doSubmit(true)
    }
  }, [secondsLeft, hasTimer, quiz, done, timedOut, doSubmit])

  const unlock = async (e) => {
    e.preventDefault()
    if (!accessCode.trim()) return
    setUnlocking(true)
    setError('')
    setTimedOut(false)
    autoSubmittedRef.current = false
    try {
      const res = await apiClient.post(`/exams/public/${token}/unlock`, { accessCode: accessCode.trim() })
      if (res.data.already_submitted) {
        setDone({ message: 'You have already submitted this exam. Your result will be shared when released.' })
        return
      }
      const serverDraft = res.data.draft_answers || {}
      const localKey = `exam-draft:${token}:${accessCode.trim().toUpperCase()}`
      let localDraft = {}
      try { localDraft = JSON.parse(localStorage.getItem(localKey) || '{}') || {} } catch { localDraft = {} }
      // prefer server draft; fall back to local for any missing answer
      const merged = { ...localDraft, ...serverDraft }
      setAnswers(merged)
      setQuiz(res.data)
      // If the exam was already started earlier (resume), skip the summary screen.
      setStarted(Boolean(res.data.started_at))
      setSaveState(Object.keys(serverDraft).length ? 'saved' : 'idle')
    } catch (err) {
      setError(err?.response?.data?.message || 'Invalid access code')
    } finally {
      setUnlocking(false)
    }
  }

  const startExam = async () => {
    setStarting(true)
    setError('')
    try {
      const res = await apiClient.post(`/exams/public/${token}/start`, { accessCode: accessCode.trim() })
      if (res.data?.remaining_seconds != null) setSecondsLeft(res.data.remaining_seconds)
      setStarted(true)
      setCurrentIdx(0)
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not start exam')
    } finally {
      setStarting(false)
    }
  }

  const setAnswer = (questionId, value) => {
    setAnswers((prev) => ({ ...prev, [String(questionId)]: value }))
    setSaveState('idle')
  }

  const progress = useMemo(() => {
    if (!quiz?.questions?.length) return { answered: 0, total: 0 }
    const total = quiz.questions.length
    const answered = quiz.questions.filter((q) => String(answers[q.id] ?? answers[String(q.id)] ?? '').trim()).length
    return { answered, total }
  }, [quiz, answers])

  if (loading) {
    return <div className="h-screen overflow-y-auto bg-slate-50 flex items-center justify-center"><p className="text-slate-500 text-sm">Loading exam…</p></div>
  }

  if (error && !meta && !quiz) {
    return (
      <div className="h-screen overflow-y-auto bg-slate-50 flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-md w-full text-center shadow-sm">
          <img src={gtsLogo} alt="GTS" className="h-12 mx-auto mb-4" />
          <p className="text-rose-600 font-medium">{error}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-screen overflow-y-auto bg-slate-50 py-10 px-4">
      <div className="max-w-3xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <img src={gtsLogo} alt="GTS" className="h-10" />
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-400 font-semibold">GTS Online {isEssay ? 'Essay' : 'MCQ'} Exam</p>
            <p className="text-sm text-slate-500">{meta?.course_title || quiz?.course_title}</p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 sm:p-8 space-y-5">
          <div>
            <h1 className="text-xl font-bold text-slate-900">{meta?.title || quiz?.title}</h1>
            {(meta?.description || quiz?.description) ? <p className="text-sm text-slate-600 mt-2">{meta?.description || quiz?.description}</p> : null}
            {(meta?.due_date || quiz?.due_date) ? <p className="text-xs text-slate-400 mt-1">Due {meta?.due_date || quiz?.due_date}</p> : null}
            {(meta?.duration_minutes ?? quiz?.duration_minutes) != null ? (
              <p className="text-xs font-medium text-indigo-700 bg-indigo-50 inline-block rounded-full px-2.5 py-0.5 mt-2">Timed: {meta?.duration_minutes ?? quiz?.duration_minutes} minutes</p>
            ) : null}
          </div>

          {done ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-5 text-center">
              <p className="font-semibold text-emerald-800">Submitted</p>
              <p className="text-sm text-emerald-700 mt-1">{done.message || 'Your answers were saved.'}</p>
            </div>
          ) : !quiz ? (
            <form onSubmit={unlock} className="space-y-4">
              <div className="rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-sm text-sky-800">
                Enter the Access ID from your exam email to confirm your identity and unlock the questions.
                {(meta?.duration_minutes ?? 0) > 0 ? <span className="block mt-1 font-medium">This exam is timed ({meta.duration_minutes} minutes) — the countdown starts when you unlock it. If you close the page or lose network, sign back in with the same Access ID to continue before time runs out.</span> : <span className="block mt-1">You can sign in again with the same Access ID if you close this page.</span>}
              </div>
              <label className="block text-sm text-slate-700">Access ID
                <input className="mt-1 w-full border border-slate-200 rounded-xl px-4 py-3 text-lg font-mono tracking-widest uppercase focus:border-sky-500 focus:ring-1 focus:ring-sky-500 outline-none" placeholder="e.g. AB12CD34" value={accessCode} onChange={(e) => setAccessCode(e.target.value.toUpperCase())} autoFocus required />
              </label>
              {error ? <p className="text-sm text-rose-600">{error}</p> : null}
              <button type="submit" disabled={unlocking || !accessCode.trim()} className="w-full bg-slate-900 text-white rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-50">{unlocking ? 'Unlocking…' : 'Unlock Exam'}</button>
            </form>
          ) : !started ? (
            <div className="space-y-4">
              <div className="flex items-center gap-4">
                {quiz.student_profile_image_url ? (
                  <img src={quiz.student_profile_image_url} alt="" className="w-14 h-14 rounded-xl object-cover border border-slate-200 shrink-0" />
                ) : null}
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">{quiz.student_name || '—'}</p>
                  <p className="text-xs text-slate-500">{quiz.course_title || meta?.course_title || ''}</p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3 text-sm">
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
                  <p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Questions</p>
                  <p className="font-medium text-slate-900 mt-0.5">{total}</p>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
                  <p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Duration</p>
                  <p className="font-medium text-slate-900 mt-0.5">{hasTimer ? `${quiz.duration_minutes} min` : 'None'}</p>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-2">
                  <p className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">Type</p>
                  <p className="font-medium text-slate-900 mt-0.5">{isEssay ? 'Essay' : 'MCQ'}</p>
                </div>
              </div>

              <div className="rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-sm text-sky-800">
                {hasTimer
                  ? `The ${quiz.duration_minutes}-minute timer starts when you click Start Exam and keeps running even if you close this page.`
                  : 'Your answers auto-save. You can close this page and continue with the same Access ID.'}
              </div>

              {error ? <p className="text-sm text-rose-600">{error}</p> : null}
              <button type="button" onClick={startExam} disabled={starting} className="w-full bg-slate-900 text-white rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-50">
                {starting ? 'Starting…' : 'Start Exam'}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); doSubmit(false) }} className="space-y-5">
              {hasTimer ? (
                <div className="sticky top-0 z-10 rounded-xl border border-slate-200 px-4 py-3 flex items-center justify-between bg-white">
                  <div className="text-sm font-medium text-slate-600">
                    Time remaining
                    {secondsLeft != null && secondsLeft <= 60 && <span className="ml-2 text-rose-600 font-semibold">— auto-submits at 0</span>}
                  </div>
                  <span className={`font-mono text-xl sm:text-2xl font-bold tracking-widest ${secondsLeft != null && secondsLeft <= 60 ? 'text-rose-600 animate-pulse' : secondsLeft != null && secondsLeft <= 300 ? 'text-amber-600' : 'text-slate-900'}`}>
                    {secondsLeft != null ? fmtTime(secondsLeft) : '—'}
                  </span>
                </div>
              ) : null}

              <div className="rounded-xl border border-slate-100 bg-slate-50 px-4 py-3 text-sm text-slate-600 flex flex-wrap items-center justify-between gap-2">
                <div>Signed in as <strong className="text-slate-900">{quiz.student_name}</strong><span className="text-slate-400"> · {progress.answered}/{progress.total} answered</span></div>
                <div className="text-xs">
                  {saveState === 'saving' ? <span className="text-slate-500">Saving draft…</span> : saveState === 'saved' ? <span className="text-emerald-600">Draft saved</span> : saveState === 'error' ? <span className="text-amber-600">Offline — answers kept on this device</span> : <span className="text-slate-400">Autosave on</span>}
                </div>
              </div>

              {/* Question navigator */}
              <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Questions</p>
                <div className="flex flex-wrap gap-2">
                  {(quiz.questions || []).map((q, idx) => (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setCurrentIdx(idx)}
                      className={`h-9 w-9 rounded-lg border text-xs font-semibold transition-colors ${currentIdx === idx ? 'bg-sky-600 border-sky-600 text-white' : String(answers[q.id] ?? answers[String(q.id)] ?? '').trim() ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-white border-slate-200 text-slate-600 hover:bg-sky-50'}`}
                    >
                      {idx + 1}
                    </button>
                  ))}
                </div>
              </div>

              {/* Current question */}
              {(() => {
                const q = (quiz.questions || [])[currentIdx]
                if (!q) return null
                return (
                  <div key={q.id} className="border border-slate-200 rounded-xl p-4 sm:p-6 space-y-3">
                    <p className="text-sm font-semibold text-slate-900"><span className="text-slate-400 mr-2">Q{currentIdx + 1}.</span>{q.question_text}</p>
                    {isEssay ? (
                      <textarea
                        className="w-full min-h-[150px] border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:border-sky-500 focus:ring-1 focus:ring-sky-500 outline-none"
                        placeholder="Type your answer here..."
                        value={answers[String(q.id)] || ''}
                        onChange={(e) => setAnswer(q.id, e.target.value)}
                        disabled={timedOut}
                      />
                    ) : (
                      <div className="space-y-2">
                        {(q.options || []).map((opt) => {
                          const selected = String(answers[q.id] ?? answers[String(q.id)] ?? '') === opt.key
                          return (
                            <button key={opt.key} type="button" onClick={() => setAnswer(q.id, opt.key)} disabled={timedOut}
                              className={`w-full text-left rounded-xl border px-3 py-2.5 text-sm transition-all flex items-start gap-3 ${selected ? 'border-sky-600 bg-sky-50 text-sky-900' : 'border-slate-200 bg-white hover:border-sky-300'}`}>
                              <span className={`shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold ${selected ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-600'}`}>{opt.key}</span>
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

              <button type="submit" disabled={submitting || (hasTimer && secondsLeft === 0) || timedOut} className="w-full bg-slate-900 text-white rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-50">
                {timedOut ? 'Time is up' : submitting ? 'Submitting…' : 'Submit Exam'}
              </button>
              <p className="text-xs text-center text-slate-400">{hasTimer ? 'Answers auto-save. You can close this page and continue with the same Access ID before time runs out. The exam auto-submits when time is up.' : 'Answers auto-save. You can close this page and continue with the same Access ID. You can only submit once.'}</p>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
