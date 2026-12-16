import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import ProtectedRoute from './components/ProtectedRoute'
import LoginPage from './pages/LoginPage'
import LecturerDashboard from './pages/LecturerDashboard'
import CoursePage from './pages/CoursePage'
import StudentProfilePage from './pages/StudentProfilePage'
import StudentDashboard from './pages/StudentDashboard'
import EnrollmentPage from './pages/EnrollmentPage'
import BookMinistryPage from './pages/BookMinistryPage'
import PublicFormPage from './pages/PublicFormPage'
import PublicQuizPage from './pages/PublicQuizPage'
import StudentExamTakePage from './pages/StudentExamTakePage'
import NotFoundPage from './pages/NotFoundPage'

const HomeRedirect = () => {
  const { user } = useAuth()
  if (!user) return <Navigate to="/login" replace />
  if (user.role === 'admin') return <Navigate to="/lecturer/courses" replace />
  if (user.role === 'lecturer') return <Navigate to="/lecturer/courses" replace />
  return <Navigate to="/student/course" replace />
}

function App() {
  return (
    <Routes>
      <Route path="/" element={<HomeRedirect />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forms/:slug" element={<PublicFormPage />} />
      <Route path="/quiz/:token" element={<PublicQuizPage />} />
      <Route path="/admin/*" element={<Navigate to="/lecturer/courses" replace />} />
      <Route
        path="/lecturer/courses/:courseId"
        element={
          <ProtectedRoute roles={['lecturer', 'admin']}>
            <CoursePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/enrollment"
        element={
          <ProtectedRoute roles={['lecturer', 'admin']}>
            <EnrollmentPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/students/:studentId"
        element={
          <ProtectedRoute roles={['lecturer', 'admin']}>
            <StudentProfilePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/book-ministry"
        element={
          <ProtectedRoute roles={['lecturer', 'admin']}>
            <BookMinistryPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/lecturer/*"
        element={
          <ProtectedRoute roles={['lecturer', 'admin']}>
            <LecturerDashboard />
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/exams/:examId/take"
        element={
          <ProtectedRoute roles={['student']}>
            <StudentExamTakePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/student/*"
        element={
          <ProtectedRoute roles={['student']}>
            <StudentDashboard />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}

export default App
