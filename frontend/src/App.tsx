import { useState } from 'react'

import LoginPage from '@/pages/LoginPage'
import MainMailPage from '@/pages/MainMailPage'
import SampleMailPage from '@/pages/SampleMailPage'

function App() {
  const [page, setPage] = useState<'sample' | 'live' | 'login'>(() =>
    new URLSearchParams(window.location.search).get('gmail') === 'connected' ? 'live' : 'sample',
  )
  const [returnPage, setReturnPage] = useState<'sample' | 'live'>(
    new URLSearchParams(window.location.search).get('gmail') === 'connected' ? 'live' : 'sample',
  )

  function openConnect(from: 'sample' | 'live') {
    setReturnPage(from)
    setPage('login')
  }

  function leaveLivePage() {
    // No account remains: drop the connected marker so a reload also opens the sample page.
    window.history.replaceState(null, '', window.location.pathname)
    setReturnPage('sample')
    setPage('sample')
  }

  if (page === 'login') return <LoginPage onBack={() => setPage(returnPage)} />
  if (page === 'live') return <MainMailPage onConnect={() => openConnect('live')} onAllDisconnected={leaveLivePage} />
  return <SampleMailPage onConnect={() => openConnect('sample')} />
}

export default App
