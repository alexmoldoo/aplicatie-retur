'use client'

import { useState, useEffect, useRef } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { RETURN_STATUS_LABEL, RETURN_STATUS_LIST, TERMINAL_STATUSES, normalizeStatus, type ReturnStatus } from '@/lib/return-status'
import { useReturnsList, applyReturnToCache, removeReturnFromCache } from '@/components/admin/useReturnsList'

interface ReturnData {
  idRetur: string
  numarComanda: string
  orderData: {
    nume: string
    numarComanda: string
  }
  products: Array<{
    id: string
    nume: string
    cantitateReturnata: number
    pret: number
    motivRetur: string
  }>
  refundData: {
    metodaRambursare?: 'card' | 'cont'
    iban?: string
    numeTitular?: string
    factura?: {
      serie: string
      numar: string
      storno?: { serie: string; numar: string; data: string }
    }
  }
  signature: string
  totalRefund: number
  status: ReturnStatus
  createdAt: string
  pdfPath: string
  qrCodeData: string
  awbNumber?: string
  shippingReceiptPhoto?: string
  packageLabelPhoto?: string
  usedCode?: { code: string; kind?: 'free_shipping' | 'direct_refund'; note: string | null } | null
}

export default function ReturnDetailsPage() {
  const params = useParams()
  const router = useRouter()
  const [returnData, setReturnData] = useState<ReturnData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [isEditMode, setIsEditMode] = useState(false)
  const [saving, setSaving] = useState(false)
  const [editedData, setEditedData] = useState<ReturnData | null>(null)
  const [copiedField, setCopiedField] = useState<string | null>(null)

  const [statusSubmitting, setStatusSubmitting] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)

  // Navigare între retururi: ID-urile vin din lista deja încărcată în memorie (fără alt fetch)
  const { returns: navReturns } = useReturnsList()
  // Dintr-un retur activ, săgețile trec doar prin cele active, ca lista. Reținem asta
  // la deschidere: dacă îl finalizezi aici, ▶ te duce tot la următorul activ.
  const navScope = useRef<{ id: string; activeOnly: boolean } | null>(null)
  const navCurrent = navReturns.find(r => r.idRetur === String(params.id))
  if (navCurrent && navScope.current?.id !== navCurrent.idRetur) {
    navScope.current = { id: navCurrent.idRetur, activeOnly: !TERMINAL_STATUSES.has(normalizeStatus(navCurrent.status)) }
  }
  const navIds = navReturns
    .filter(r => !navScope.current?.activeOnly || r.idRetur === String(params.id) || !TERMINAL_STATUSES.has(normalizeStatus(r.status)))
    .map(r => r.idRetur)

  // Storno factură SmartBill
  const [stornoOpen, setStornoOpen] = useState(false)
  const [stornoLoading, setStornoLoading] = useState(false)
  const [stornoSerie, setStornoSerie] = useState('')
  const [stornoNumar, setStornoNumar] = useState('')
  const [stornoConfigured, setStornoConfigured] = useState(true)
  const [stornoDetectMsg, setStornoDetectMsg] = useState<string | null>(null)
  const [stornoError, setStornoError] = useState<string | null>(null)
  const [stornoResult, setStornoResult] = useState<string | null>(null)

  interface TrackingEvent {
    statusId: number
    status: string
    statusDate: string
    transitLocation?: string
  }
  interface TrackingData {
    awbNumber: string | null
    expeditionStatus: string | null
    expeditionStatusId: number | null
    history: TrackingEvent[]
    appliedStatus: string | null
  }
  const [tracking, setTracking] = useState<TrackingData | null>(null)
  const [trackingLoading, setTrackingLoading] = useState(false)
  const [trackingError, setTrackingError] = useState<string | null>(null)
  const [trackingMsg, setTrackingMsg] = useState<string | null>(null)

  const refreshTracking = async () => {
    if (!returnData?.awbNumber) return
    setTrackingLoading(true)
    setTrackingError(null)
    setTrackingMsg(null)
    try {
      const r = await fetch(`/api/admin/returns/${params.id}/tracking`, { cache: 'no-store' })
      const data = await r.json()
      if (!r.ok || !data.success) {
        setTrackingError(data?.message || 'Eroare la verificarea tracking-ului.')
        return
      }
      setTracking({
        awbNumber: data.awbNumber,
        expeditionStatus: data.expeditionStatus,
        expeditionStatusId: data.expeditionStatusId,
        history: data.history || [],
        appliedStatus: data.appliedStatus || null,
      })
      if (data.appliedStatus) {
        setTrackingMsg(`Status actualizat automat la „${RETURN_STATUS_LABEL[data.appliedStatus as ReturnStatus] || data.appliedStatus}".`)
        await loadReturnDetails()
      }
    } catch {
      setTrackingError('Eroare la conectare.')
    } finally {
      setTrackingLoading(false)
    }
  }

  const handleStatusSelect = async (next: ReturnStatus) => {
    if (!returnData || next === returnData.status || statusSubmitting) return
    const ok = window.confirm(
      `Schimbi statusul din „${RETURN_STATUS_LABEL[returnData.status]}" în „${RETURN_STATUS_LABEL[next]}"?`
    )
    if (!ok) return
    setStatusSubmitting(true)
    setStatusError(null)
    try {
      const r = await fetch(`/api/returns/${params.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: next }),
      })
      const data = await r.json()
      if (!r.ok || !data.success) {
        setStatusError(data?.message || 'Eroare la schimbarea statusului.')
        return
      }
      setReturnData(data.return)
      setEditedData(data.return)
      applyReturnToCache(data.return)
    } catch {
      setStatusError('Eroare la conectare.')
    } finally {
      setStatusSubmitting(false)
    }
  }

  useEffect(() => {
    // Reset la schimbarea returului (navigare cu săgeți) ca să nu rămână date vechi
    setLoading(true)
    setTracking(null)
    setTrackingError(null)
    setTrackingMsg(null)
    setIsEditMode(false)
    setStornoOpen(false)
    setStornoError(null)
    setStornoResult(null)
    loadReturnDetails()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id])

  const navIdx = navIds.indexOf(String(params.id))
  // Lista e sortată desc (cel mai nou primul): ▶ = mai nou (idx-1), ◀ = mai vechi (idx+1)
  const newerId = navIdx > 0 ? navIds[navIdx - 1] : null
  const olderId = navIdx >= 0 && navIdx < navIds.length - 1 ? navIds[navIdx + 1] : null

  const handleStornoPreview = async () => {
    setStornoLoading(true)
    setStornoError(null)
    setStornoResult(null)
    setStornoDetectMsg(null)
    try {
      const r = await fetch(`/api/admin/returns/${params.id}/storno`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview' }),
      })
      const data = await r.json()
      if (!data.success) {
        setStornoError(data.message || 'Eroare la căutarea facturii.')
        return
      }
      if (data.alreadyStorno) {
        setStornoResult(data.message)
        await loadReturnDetails()
        return
      }
      setStornoSerie(data.factura?.serie || '')
      setStornoNumar(data.factura?.numar || '')
      setStornoConfigured(!!data.smartbillConfigured)
      if (!data.factura) {
        setStornoDetectMsg(data.detectError || 'Factura nu a fost găsită automat — completează seria și numărul.')
      }
      setStornoOpen(true)
    } catch {
      setStornoError('Eroare de rețea.')
    } finally {
      setStornoLoading(false)
    }
  }

  const handleStornoExecute = async () => {
    if (!stornoSerie.trim() || !stornoNumar.trim()) {
      setStornoError('Completează seria și numărul facturii.')
      return
    }
    setStornoLoading(true)
    setStornoError(null)
    try {
      const r = await fetch(`/api/admin/returns/${params.id}/storno`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'execute', serie: stornoSerie.trim(), numar: stornoNumar.trim() }),
      })
      const data = await r.json()
      if (!data.success) {
        setStornoError(data.message || 'Eroare la stornare.')
        return
      }
      setStornoResult(data.message)
      setStornoOpen(false)
      if (!data.demo) {
        await loadReturnDetails()
      }
    } catch {
      setStornoError('Eroare de rețea.')
    } finally {
      setStornoLoading(false)
    }
  }

  // Auto-cere tracking-ul SameDay la deschiderea returului. Endpointul aplică
  // și statusul nou dacă curierul a avansat. Nu rulăm pe statusuri terminale
  // sau pe PRIMIT (operatorul a confirmat manual; tracking-ul nu mai contează).
  useEffect(() => {
    if (!returnData?.awbNumber) return
    if (TERMINAL_STATUSES.has(returnData.status) || returnData.status === 'PRIMIT' || returnData.status === 'IN_PLATA') return
    if (tracking?.awbNumber === returnData.awbNumber) return
    refreshTracking()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnData?.awbNumber, returnData?.status])

  const loadReturnDetails = async () => {
    try {
      const response = await fetch(`/api/returns/${params.id}`)
      const data = await response.json()
      
      if (data.success) {
        setReturnData(data.return)
        setEditedData(data.return)
        applyReturnToCache(data.return)
        // Venit din lista de retururi cu „#factura" → derulăm direct la cardul de factură
        if (typeof window !== 'undefined' && window.location.hash === '#factura') {
          setTimeout(() => document.getElementById('factura')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150)
        }
      } else {
        setError(data.message || 'Eroare la încărcarea detaliilor returului')
      }
    } catch (error) {
      setError('Eroare la conectare. Vă rugăm să încercați din nou.')
    } finally {
      setLoading(false)
    }
  }

  const handleDelete = async () => {
    if (!returnData) return
    
    const confirmed = window.confirm(`Ești sigur că vrei să ștergi returul ${returnData.idRetur}?\n\nAceastă acțiune nu poate fi anulată!`)
    if (!confirmed) return

    try {
      const response = await fetch(`/api/returns/${params.id}`, {
        method: 'DELETE',
      })

      const data = await response.json()
      if (data.success) {
        removeReturnFromCache(String(params.id))
        alert('Retur șters cu succes!')
        router.push('/admin')
      } else {
        alert('Eroare la ștergere: ' + (data.message || 'Eroare necunoscută'))
      }
    } catch (error) {
      alert('Eroare la conectare.')
    }
  }

  const handleSave = async () => {
    if (!editedData) return

    setSaving(true)
    try {
      const response = await fetch(`/api/returns/${params.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editedData),
      })

      const data = await response.json()
      if (data.success) {
        setReturnData(data.return)
        setEditedData(data.return)
        applyReturnToCache(data.return)
        setIsEditMode(false)
        alert('Modificări salvate cu succes!')
      } else {
        alert('Eroare la salvare: ' + (data.message || 'Eroare necunoscută'))
      }
    } catch (error) {
      alert('Eroare la conectare.')
    } finally {
      setSaving(false)
    }
  }

  const handleCancel = () => {
    if (returnData) {
      setEditedData(returnData)
    }
    setIsEditMode(false)
  }

  const recalculateTotal = () => {
    if (!editedData) return
    
    const newTotal = editedData.products.reduce((sum, p) => {
      return sum + (p.pret * p.cantitateReturnata)
    }, 0)
    
    setEditedData({ ...editedData, totalRefund: newTotal })
  }

  const addProduct = () => {
    if (!editedData) return
    
    const newProduct = {
      id: `new-${Date.now()}`,
      nume: '',
      cantitateReturnata: 1,
      pret: 0,
      motivRetur: '',
    }
    
    setEditedData({
      ...editedData,
      products: [...editedData.products, newProduct]
    })
  }

  const removeProduct = (productId: string) => {
    if (!editedData) return
    
    setEditedData({
      ...editedData,
      products: editedData.products.filter(p => p.id !== productId)
    })
    recalculateTotal()
  }

  const updateProduct = (productId: string, field: string, value: any) => {
    if (!editedData) return
    
    setEditedData({
      ...editedData,
      products: editedData.products.map(p => 
        p.id === productId ? { ...p, [field]: value } : p
      )
    })
    
    if (field === 'pret' || field === 'cantitateReturnata') {
      setTimeout(recalculateTotal, 100)
    }
  }

  const handleCopy = async (text: string, field: string) => {
    const showFeedback = () => {
      setCopiedField(field)
      setTimeout(() => setCopiedField(null), 1500)
    }
    try {
      await navigator.clipboard.writeText(text)
      showFeedback()
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.focus()
      ta.select()
      try {
        document.execCommand('copy')
        showFeedback()
      } catch {}
      document.body.removeChild(ta)
    }
  }

  const copyBtnStyle = (active: boolean): React.CSSProperties => ({
    padding: '10px 14px',
    borderRadius: '8px',
    backgroundColor: active ? '#4CAF50' : '#26a69a',
    color: '#fff',
    border: 'none',
    fontSize: '13px',
    fontWeight: 'bold',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flexShrink: 0,
    boxShadow: '0 2px 6px rgba(38, 166, 154, 0.25)',
  })

  const getStatusColor = (status: string) => {
    switch (normalizeStatus(status)) {
      case 'INITIAT': return '#2196F3'
      case 'PRELUAT_CURIER': return '#FF9800'
      case 'IN_TRANZIT': return '#FB8C00'
      case 'LIVRAT': return '#9C27B0'
      case 'PRIMIT': return '#00BCD4'
      case 'IN_PLATA': return '#F9A825'
      case 'FINALIZAT': return '#4CAF50'
      case 'ANULAT': return '#f44336'
      default: return '#666'
    }
  }

  const getStatusLabel = (status: string) => RETURN_STATUS_LABEL[normalizeStatus(status)]

  if (loading) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        minHeight: '50vh',
        backgroundColor: '#f5f5f5'
      }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{
            width: '50px',
            height: '50px',
            border: '4px solid #f3f3f3',
            borderTop: '4px solid #26a69a',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite',
            margin: '0 auto 20px'
          }} />
          <p style={{ fontSize: '16px', color: '#666' }}>Se încarcă...</p>
        </div>
        <style jsx>{`
          @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        `}</style>
      </div>
    )
  }

  if (error || !returnData || !editedData) {
    return (
      <div style={{
        padding: '40px',
        textAlign: 'center',
        backgroundColor: '#f5f5f5',
        minHeight: '50vh',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center'
      }}>
        <p style={{ fontSize: '18px', color: '#f44336', marginBottom: '20px', fontWeight: 'bold' }}>
          {error || 'Returul nu a fost găsit'}
        </p>
        <button
          onClick={() => router.push('/admin')}
          style={{
            padding: '12px 24px',
            borderRadius: '8px',
            backgroundColor: '#26a69a',
            color: '#fff',
            border: 'none',
            fontSize: '14px',
            fontWeight: 'bold',
            cursor: 'pointer',
            boxShadow: '0 2px 8px rgba(38, 166, 154, 0.3)'
          }}
        >
          Înapoi la Admin
        </button>
      </div>
    )
  }

  const dataToDisplay = isEditMode ? editedData : returnData

  return (
    <div style={{
      backgroundColor: '#f5f5f5',
      minHeight: '100vh',
      padding: '20px'
    }}>
      <div style={{
        backgroundColor: '#fff',
        borderRadius: '16px',
        padding: '40px',
        boxShadow: '0 4px 20px rgba(0, 0, 0, 0.1)',
        maxWidth: '1200px',
        margin: '0 auto'
      }}>
        {/* Header */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          marginBottom: '30px',
          paddingBottom: '20px',
          borderBottom: '2px solid #e0e0e0'
        }}>
          <div>
            <h1 style={{
              fontSize: '12px',
              fontWeight: 'bold',
              textTransform: 'uppercase',
              marginBottom: '10px',
              letterSpacing: '1px',
              color: '#666'
            }}>ADMIN PANEL</h1>
            <h2 style={{
              fontSize: '32px',
              fontWeight: 'bold',
              textTransform: 'uppercase',
              marginBottom: '8px',
              color: '#333'
            }}>EDITOR RETUR</h2>
            <p style={{
              fontSize: '14px',
              color: '#666'
            }}>ID Retur: {dataToDisplay.idRetur}</p>
            {navIdx >= 0 && navIds.length > 1 && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                marginTop: '12px'
              }}>
                <button
                  onClick={() => olderId && router.push(`/admin/returns/${olderId}`)}
                  disabled={!olderId}
                  title="Returul anterior (mai vechi)"
                  style={{
                    padding: '8px 14px',
                    borderRadius: '8px',
                    border: '1px solid #e0e0e0',
                    backgroundColor: olderId ? '#fff' : '#f5f5f5',
                    color: olderId ? '#333' : '#bbb',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    cursor: olderId ? 'pointer' : 'not-allowed'
                  }}
                >
                  ◀
                </button>
                <span style={{ fontSize: '13px', color: '#666', whiteSpace: 'nowrap' }}>
                  {navIds.length - navIdx} din {navIds.length}
                </span>
                <button
                  onClick={() => newerId && router.push(`/admin/returns/${newerId}`)}
                  disabled={!newerId}
                  title="Returul următor (mai nou)"
                  style={{
                    padding: '8px 14px',
                    borderRadius: '8px',
                    border: '1px solid #e0e0e0',
                    backgroundColor: newerId ? '#fff' : '#f5f5f5',
                    color: newerId ? '#333' : '#bbb',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    cursor: newerId ? 'pointer' : 'not-allowed'
                  }}
                >
                  ▶
                </button>
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
            {!isEditMode ? (
              <>
                <button
                  onClick={() => setIsEditMode(true)}
                  style={{
                    padding: '12px 24px',
                    borderRadius: '8px',
                    backgroundColor: '#26a69a',
                    color: '#fff',
                    border: 'none',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                    boxShadow: '0 2px 8px rgba(38, 166, 154, 0.3)'
                  }}
                >
                  Editează
                </button>
                <button
                  onClick={() => window.open(`/api/returns/${dataToDisplay.idRetur}/pdf`, '_blank')}
                  style={{
                    padding: '12px 24px',
                    borderRadius: '8px',
                    backgroundColor: '#2196F3',
                    color: '#fff',
                    border: 'none',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                    boxShadow: '0 2px 8px rgba(33, 150, 243, 0.3)'
                  }}
                >
                  Descarcă PDF
                </button>
                <button
                  onClick={handleDelete}
                  style={{
                    padding: '12px 24px',
                    borderRadius: '8px',
                    backgroundColor: '#f44336',
                    color: '#fff',
                    border: 'none',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                    boxShadow: '0 2px 8px rgba(244, 67, 54, 0.3)'
                  }}
                >
                  Șterge
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={handleSave}
                  disabled={saving}
                  style={{
                    padding: '12px 24px',
                    borderRadius: '8px',
                    backgroundColor: saving ? '#ccc' : '#4CAF50',
                    color: '#fff',
                    border: 'none',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    cursor: saving ? 'not-allowed' : 'pointer',
                    boxShadow: saving ? 'none' : '0 2px 8px rgba(76, 175, 80, 0.3)'
                  }}
                >
                  {saving ? 'Se salvează...' : 'Salvează'}
                </button>
                <button
                  onClick={handleCancel}
                  disabled={saving}
                  style={{
                    padding: '12px 24px',
                    borderRadius: '8px',
                    backgroundColor: '#e0e0e0',
                    color: '#333',
                    border: 'none',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    cursor: saving ? 'not-allowed' : 'pointer'
                  }}
                >
                  Anulează
                </button>
              </>
            )}
            <button
              onClick={() => router.push('/admin')}
              style={{
                padding: '12px 24px',
                borderRadius: '8px',
                backgroundColor: '#e0e0e0',
                color: '#333',
                border: 'none',
                fontSize: '14px',
                fontWeight: 'bold',
                cursor: 'pointer'
              }}
            >
              Înapoi
            </button>
          </div>
        </div>

        {/* Informații generale */}
        <div style={{
          backgroundColor: '#f9f9f9',
          borderRadius: '12px',
          padding: '24px',
          marginBottom: '24px'
        }}>
          <h2 style={{
            fontSize: '18px',
            fontWeight: 'bold',
            marginBottom: '20px',
            color: '#333'
          }}>
            Informații generale
          </h2>
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
            gap: '20px'
          }}>
            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                ID Retur
              </label>
              <div style={{
                padding: '10px',
                backgroundColor: '#fff',
                borderRadius: '8px',
                fontSize: '14px',
                fontWeight: 'bold',
                color: '#26a69a',
                border: '1px solid #e0e0e0'
              }}>
                {dataToDisplay.idRetur}
              </div>
            </div>
            
            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                Număr Comandă {isEditMode && <span style={{ color: '#f44336' }}>*</span>}
              </label>
              {isEditMode ? (
                <input
                  type="text"
                  value={editedData.orderData.numarComanda}
                  onChange={(e) => setEditedData({
                    ...editedData,
                    orderData: { ...editedData.orderData, numarComanda: e.target.value },
                    numarComanda: e.target.value
                  })}
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '8px',
                    border: '1px solid #e0e0e0',
                    fontSize: '14px',
                    outline: 'none',
                    boxSizing: 'border-box'
                  }}
                />
              ) : (
                <div style={{
                  padding: '10px',
                  backgroundColor: '#fff',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: 'bold',
                  border: '1px solid #e0e0e0'
                }}>
                  {dataToDisplay.numarComanda}
                </div>
              )}
            </div>

            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                Nume Client {isEditMode && <span style={{ color: '#f44336' }}>*</span>}
              </label>
              {isEditMode ? (
                <input
                  type="text"
                  value={editedData.orderData.nume}
                  onChange={(e) => setEditedData({
                    ...editedData,
                    orderData: { ...editedData.orderData, nume: e.target.value }
                  })}
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '8px',
                    border: '1px solid #e0e0e0',
                    fontSize: '14px',
                    outline: 'none',
                    boxSizing: 'border-box'
                  }}
                />
              ) : (
                <div style={{
                  padding: '10px',
                  backgroundColor: '#fff',
                  borderRadius: '8px',
                  fontSize: '14px',
                  fontWeight: 'bold',
                  border: '1px solid #e0e0e0'
                }}>
                  {dataToDisplay.orderData.nume}
                </div>
              )}
            </div>

            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                Status
              </label>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <span style={{
                  width: '10px',
                  height: '10px',
                  borderRadius: '50%',
                  backgroundColor: getStatusColor(returnData.status),
                  display: 'inline-block',
                  flexShrink: 0,
                }} />
                <select
                  value={returnData.status}
                  onChange={(e) => handleStatusSelect(e.target.value as ReturnStatus)}
                  disabled={isEditMode || statusSubmitting}
                  title={isEditMode ? 'Ieși din modul editare ca să schimbi statusul' : 'Schimbă statusul'}
                  style={{
                    flex: 1,
                    padding: '10px',
                    borderRadius: '8px',
                    border: '1px solid #e0e0e0',
                    fontSize: '14px',
                    backgroundColor: isEditMode ? '#f5f5f5' : '#fff',
                    cursor: isEditMode || statusSubmitting ? 'not-allowed' : 'pointer',
                    outline: 'none',
                    boxSizing: 'border-box',
                    opacity: isEditMode ? 0.6 : 1,
                  }}
                >
                  {RETURN_STATUS_LIST.map((k) => (
                    <option key={k} value={k} disabled={k === 'IN_PLATA' && returnData.status !== 'IN_PLATA'}>
                      {RETURN_STATUS_LABEL[k]}
                    </option>
                  ))}
                </select>
                {statusSubmitting && (
                  <span style={{ fontSize: '12px', color: '#666' }}>Se salvează…</span>
                )}
              </div>
              {statusError && (
                <div style={{ fontSize: '12px', color: '#dc2626', marginTop: '6px' }}>
                  {statusError}
                </div>
              )}
            </div>

            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                Data Creării
              </label>
              <div style={{
                padding: '10px',
                backgroundColor: '#f5f5f5',
                borderRadius: '8px',
                fontSize: '14px',
                border: '1px solid #e0e0e0'
              }}>
                {new Date(dataToDisplay.createdAt).toLocaleString('ro-RO')}
              </div>
            </div>

            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                Total Rambursare {isEditMode && <span style={{ color: '#f44336' }}>*</span>}
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                {isEditMode ? (
                  <>
                    <input
                      type="number"
                      step="0.01"
                      value={editedData.totalRefund}
                      onChange={(e) => setEditedData({
                        ...editedData,
                        totalRefund: parseFloat(e.target.value) || 0
                      })}
                      style={{
                        flex: 1,
                        padding: '10px',
                        borderRadius: '8px',
                        border: '1px solid #e0e0e0',
                        fontSize: '14px',
                        outline: 'none',
                        boxSizing: 'border-box'
                      }}
                    />
                    <button
                      onClick={recalculateTotal}
                      type="button"
                      style={{
                        padding: '10px 16px',
                        borderRadius: '8px',
                        backgroundColor: '#26a69a',
                        color: '#fff',
                        border: 'none',
                        fontSize: '12px',
                        fontWeight: 'bold',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      Recalculează
                    </button>
                  </>
                ) : (
                  <div style={{
                    flex: 1,
                    padding: '10px',
                    backgroundColor: '#fff',
                    borderRadius: '8px',
                    fontSize: '18px',
                    fontWeight: 'bold',
                    color: '#26a69a',
                    border: '1px solid #e0e0e0'
                  }}>
                    {dataToDisplay.totalRefund.toFixed(2)} RON
                  </div>
                )}
              </div>
            </div>
          </div>

          {dataToDisplay.usedCode && (() => {
            const isDirectRefund = dataToDisplay.usedCode.kind === 'direct_refund'
            const palette = isDirectRefund
              ? { bg: '#fef3c7', border: '#fcd34d', titleColor: '#92400e', subColor: '#b45309', chipBg: '#fde68a' }
              : { bg: '#ecfdf5', border: '#a7f3d0', titleColor: '#065f46', subColor: '#047857', chipBg: '#d1fae5' }
            return (
              <div style={{
                marginTop: '20px',
                padding: '14px 18px',
                borderRadius: '10px',
                backgroundColor: palette.bg,
                border: `1px solid ${palette.border}`,
                display: 'flex',
                gap: '12px',
                alignItems: 'flex-start',
                flexWrap: 'wrap'
              }}>
                <div style={{ fontSize: '20px', lineHeight: 1 }}>{isDirectRefund ? '💸' : '🎟️'}</div>
                <div style={{ flex: 1, minWidth: '200px' }}>
                  <div style={{ fontSize: '14px', fontWeight: 'bold', color: palette.titleColor, marginBottom: '4px' }}>
                    {isDirectRefund ? 'Decont direct aplicat' : 'Retur gratuit aplicat'} — cod{' '}
                    <span style={{ fontFamily: 'monospace', backgroundColor: palette.chipBg, padding: '2px 8px', borderRadius: '6px' }}>
                      {dataToDisplay.usedCode.code}
                    </span>
                  </div>
                  {isDirectRefund && (
                    <div style={{ fontSize: '13px', color: palette.subColor, marginBottom: dataToDisplay.usedCode.note ? '4px' : 0 }}>
                      Plătește IBAN-ul clientului și marchează manual ca FINALIZAT după transfer. Coletul nu se ridică — clientul păstrează produsul.
                    </div>
                  )}
                  {dataToDisplay.usedCode.note && (
                    <div style={{ fontSize: '13px', color: palette.subColor }}>
                      Notă: {dataToDisplay.usedCode.note}
                    </div>
                  )}
                </div>
              </div>
            )
          })()}
        </div>

        {/* Produse returnate */}
        <div style={{
          backgroundColor: '#f9f9f9',
          borderRadius: '12px',
          padding: '24px',
          marginBottom: '24px'
        }}>
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '20px'
          }}>
            <h2 style={{
              fontSize: '18px',
              fontWeight: 'bold',
              color: '#333'
            }}>
              Produse returnate
            </h2>
            {isEditMode && (
              <button
                onClick={addProduct}
                type="button"
                style={{
                  padding: '10px 20px',
                  borderRadius: '8px',
                  backgroundColor: '#4CAF50',
                  color: '#fff',
                  border: 'none',
                  fontSize: '14px',
                  fontWeight: 'bold',
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(76, 175, 80, 0.3)'
                }}
              >
                + Adaugă produs
              </button>
            )}
          </div>
          <div style={{
            overflowX: 'auto',
            backgroundColor: '#fff',
            borderRadius: '8px',
            border: '1px solid #e0e0e0'
          }}>
            <table style={{
              width: '100%',
              borderCollapse: 'collapse'
            }}>
              <thead>
                <tr style={{ backgroundColor: '#f5f5f5' }}>
                  <th style={{
                    padding: '12px',
                    textAlign: 'left',
                    borderBottom: '2px solid #e0e0e0',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    color: '#333'
                  }}>
                    Produs
                  </th>
                  <th style={{
                    padding: '12px',
                    textAlign: 'center',
                    borderBottom: '2px solid #e0e0e0',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    color: '#333'
                  }}>
                    Cantitate
                  </th>
                  <th style={{
                    padding: '12px',
                    textAlign: 'right',
                    borderBottom: '2px solid #e0e0e0',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    color: '#333'
                  }}>
                    Preț unitar
                  </th>
                  <th style={{
                    padding: '12px',
                    textAlign: 'right',
                    borderBottom: '2px solid #e0e0e0',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    color: '#333'
                  }}>
                    Total
                  </th>
                  <th style={{
                    padding: '12px',
                    textAlign: 'left',
                    borderBottom: '2px solid #e0e0e0',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    color: '#333'
                  }}>
                    Motiv retur
                  </th>
                  {isEditMode && (
                    <th style={{
                      padding: '12px',
                      textAlign: 'center',
                      borderBottom: '2px solid #e0e0e0',
                      fontSize: '14px',
                      fontWeight: 'bold',
                      color: '#333'
                    }}>
                      Acțiuni
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {dataToDisplay.products.map((product, index) => (
                  <tr key={product.id} style={{
                    borderBottom: index < dataToDisplay.products.length - 1 ? '1px solid #e0e0e0' : 'none'
                  }}>
                    <td style={{ padding: '12px' }}>
                      {isEditMode ? (
                        <input
                          type="text"
                          value={product.nume}
                          onChange={(e) => updateProduct(product.id, 'nume', e.target.value)}
                          style={{
                            width: '100%',
                            padding: '8px',
                            borderRadius: '6px',
                            border: '1px solid #e0e0e0',
                            fontSize: '14px',
                            outline: 'none',
                            boxSizing: 'border-box'
                          }}
                        />
                      ) : (
                        <span style={{ fontSize: '14px', color: '#333' }}>{product.nume}</span>
                      )}
                    </td>
                    <td style={{ padding: '12px', textAlign: 'center' }}>
                      {isEditMode ? (
                        <input
                          type="number"
                          min="1"
                          value={product.cantitateReturnata}
                          onChange={(e) => updateProduct(product.id, 'cantitateReturnata', parseInt(e.target.value) || 1)}
                          style={{
                            width: '70px',
                            padding: '8px',
                            borderRadius: '6px',
                            border: '1px solid #e0e0e0',
                            fontSize: '14px',
                            textAlign: 'center',
                            outline: 'none',
                            boxSizing: 'border-box'
                          }}
                        />
                      ) : (
                        <span style={{ fontSize: '14px', color: '#333' }}>{product.cantitateReturnata}</span>
                      )}
                    </td>
                    <td style={{ padding: '12px', textAlign: 'right' }}>
                      {isEditMode ? (
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={product.pret}
                          onChange={(e) => updateProduct(product.id, 'pret', parseFloat(e.target.value) || 0)}
                          style={{
                            width: '100px',
                            padding: '8px',
                            borderRadius: '6px',
                            border: '1px solid #e0e0e0',
                            fontSize: '14px',
                            textAlign: 'right',
                            outline: 'none',
                            boxSizing: 'border-box'
                          }}
                        />
                      ) : (
                        <span style={{ fontSize: '14px', color: '#333' }}>{product.pret.toFixed(2)} RON</span>
                      )}
                    </td>
                    <td style={{
                      padding: '12px',
                      textAlign: 'right',
                      fontWeight: 'bold',
                      color: '#26a69a'
                    }}>
                      {(product.pret * product.cantitateReturnata).toFixed(2)} RON
                    </td>
                    <td style={{ padding: '12px' }}>
                      {isEditMode ? (
                        <textarea
                          value={product.motivRetur}
                          onChange={(e) => updateProduct(product.id, 'motivRetur', e.target.value)}
                          rows={2}
                          style={{
                            width: '100%',
                            padding: '8px',
                            borderRadius: '6px',
                            border: '1px solid #e0e0e0',
                            fontSize: '14px',
                            outline: 'none',
                            resize: 'vertical',
                            boxSizing: 'border-box',
                            fontFamily: 'inherit'
                          }}
                        />
                      ) : (
                        <span style={{ fontSize: '14px', color: '#666' }}>{product.motivRetur}</span>
                      )}
                    </td>
                    {isEditMode && (
                      <td style={{ padding: '12px', textAlign: 'center' }}>
                        <button
                          onClick={() => removeProduct(product.id)}
                          type="button"
                          style={{
                            padding: '6px 12px',
                            borderRadius: '6px',
                            backgroundColor: '#f44336',
                            color: '#fff',
                            border: 'none',
                            fontSize: '12px',
                            fontWeight: 'bold',
                            cursor: 'pointer'
                          }}
                        >
                          Șterge
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Date rambursare */}
        <div style={{
          backgroundColor: '#f9f9f9',
          borderRadius: '12px',
          padding: '24px',
          marginBottom: '24px'
        }}>
          <h2 style={{
            fontSize: '18px',
            fontWeight: 'bold',
            marginBottom: '20px',
            color: '#333'
          }}>
            Date rambursare
          </h2>
          {dataToDisplay.refundData.metodaRambursare === 'card' && !isEditMode ? (
            <div style={{
              padding: '16px',
              backgroundColor: '#e8f5e9',
              border: '1px solid #a5d6a7',
              borderRadius: '10px',
              color: '#2e7d32',
              fontSize: '14px',
              fontWeight: 'bold',
              display: 'flex',
              alignItems: 'center',
              gap: '10px'
            }}>
              <span style={{ fontSize: '20px' }}>💳</span>
              Plată cu cardul — banii se întorc automat pe cardul original. Nu e nevoie de IBAN.
            </div>
          ) : (
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: '20px'
          }}>
            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                IBAN {isEditMode && <span style={{ color: '#f44336' }}>*</span>}
              </label>
              {isEditMode ? (
                <input
                  type="text"
                  value={editedData.refundData.iban || ''}
                  onChange={(e) => setEditedData({
                    ...editedData,
                    refundData: { ...editedData.refundData, iban: e.target.value }
                  })}
                  placeholder="RO48BTRLRONCRT0CK8989101"
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '8px',
                    border: '1px solid #e0e0e0',
                    fontSize: '14px',
                    fontFamily: 'monospace',
                    outline: 'none',
                    boxSizing: 'border-box'
                  }}
                />
              ) : (
                <div style={{ display: 'flex', gap: '8px', alignItems: 'stretch' }}>
                  <div style={{
                    flex: 1,
                    padding: '10px',
                    backgroundColor: '#fff',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    fontFamily: 'monospace',
                    border: '1px solid #e0e0e0',
                    minHeight: '40px',
                    color: dataToDisplay.refundData.iban ? '#333' : '#999',
                    wordBreak: 'break-all',
                  }}>
                    {dataToDisplay.refundData.iban || '(necompletat)'}
                  </div>
                  {dataToDisplay.refundData.iban && (
                    <button
                      type="button"
                      onClick={() => handleCopy(dataToDisplay.refundData.iban!, 'iban')}
                      style={copyBtnStyle(copiedField === 'iban')}
                    >
                      {copiedField === 'iban' ? '✓ Copiat' : 'Copiază'}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div>
              <label style={{
                display: 'block',
                fontSize: '12px',
                color: '#666',
                marginBottom: '6px',
                fontWeight: 'bold'
              }}>
                Nume Titular {isEditMode && <span style={{ color: '#f44336' }}>*</span>}
              </label>
              {isEditMode ? (
                <input
                  type="text"
                  value={editedData.refundData.numeTitular || ''}
                  onChange={(e) => setEditedData({
                    ...editedData,
                    refundData: { ...editedData.refundData, numeTitular: e.target.value }
                  })}
                  placeholder="Nume complet titular cont"
                  style={{
                    width: '100%',
                    padding: '10px',
                    borderRadius: '8px',
                    border: '1px solid #e0e0e0',
                    fontSize: '14px',
                    outline: 'none',
                    boxSizing: 'border-box'
                  }}
                />
              ) : (
                <div style={{ display: 'flex', gap: '8px', alignItems: 'stretch' }}>
                  <div style={{
                    flex: 1,
                    padding: '10px',
                    backgroundColor: '#fff',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    border: '1px solid #e0e0e0',
                    minHeight: '40px',
                    color: dataToDisplay.refundData.numeTitular ? '#333' : '#999',
                  }}>
                    {dataToDisplay.refundData.numeTitular || '(necompletat)'}
                  </div>
                  {dataToDisplay.refundData.numeTitular && (
                    <button
                      type="button"
                      onClick={() => handleCopy(dataToDisplay.refundData.numeTitular!, 'nume_titular')}
                      style={copyBtnStyle(copiedField === 'nume_titular')}
                    >
                      {copiedField === 'nume_titular' ? '✓ Copiat' : 'Copiază'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          )}

          {!isEditMode && dataToDisplay.numarComanda && (() => {
            const orderNoClean = dataToDisplay.numarComanda.replace(/^#/, '')
            const paymentText = `Plata retur nr comanda ${orderNoClean}`
            return (
              <div style={{ marginTop: '20px' }}>
                <label style={{
                  display: 'block',
                  fontSize: '12px',
                  color: '#666',
                  marginBottom: '6px',
                  fontWeight: 'bold'
                }}>
                  Detalii plată
                </label>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'stretch' }}>
                  <div style={{
                    flex: 1,
                    padding: '10px',
                    backgroundColor: '#fff',
                    borderRadius: '8px',
                    fontSize: '14px',
                    fontWeight: 'bold',
                    border: '1px solid #e0e0e0',
                    minHeight: '40px',
                    color: '#333',
                  }}>
                    {paymentText}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(paymentText, 'payment_details')}
                    style={copyBtnStyle(copiedField === 'payment_details')}
                  >
                    {copiedField === 'payment_details' ? '✓ Copiat' : 'Copiază'}
                  </button>
                </div>
              </div>
            )
          })()}
        </div>

        {/* Factură SmartBill (storno) */}
        {!isEditMode && (
          <div id="factura" style={{
            backgroundColor: '#f9f9f9',
            borderRadius: '12px',
            padding: '24px',
            marginBottom: '24px'
          }}>
            <h2 style={{
              fontSize: '18px',
              fontWeight: 'bold',
              marginBottom: '16px',
              color: '#333'
            }}>
              Factură
            </h2>

            {dataToDisplay.refundData.factura?.storno ? (
              <div style={{
                padding: '16px',
                backgroundColor: '#e8f5e9',
                border: '1px solid #a5d6a7',
                borderRadius: '10px',
                color: '#2e7d32',
                fontSize: '14px',
                fontWeight: 'bold'
              }}>
                ✓ Factura {dataToDisplay.refundData.factura.serie} {dataToDisplay.refundData.factura.numar} a fost stornată
                — storno {dataToDisplay.refundData.factura.storno.serie} {dataToDisplay.refundData.factura.storno.numar} din {dataToDisplay.refundData.factura.storno.data}
              </div>
            ) : (
              <>
                {stornoResult && (
                  <div style={{
                    padding: '14px 16px',
                    backgroundColor: '#e3f2fd',
                    border: '1px solid #90caf9',
                    borderRadius: '10px',
                    color: '#1565c0',
                    fontSize: '14px',
                    marginBottom: '12px'
                  }}>
                    {stornoResult}
                  </div>
                )}
                {stornoError && (
                  <div style={{
                    padding: '14px 16px',
                    backgroundColor: '#ffebee',
                    border: '1px solid #ef9a9a',
                    borderRadius: '10px',
                    color: '#c62828',
                    fontSize: '14px',
                    marginBottom: '12px'
                  }}>
                    {stornoError}
                  </div>
                )}

                {!stornoOpen ? (
                  <button
                    onClick={handleStornoPreview}
                    disabled={stornoLoading}
                    style={{
                      padding: '12px 24px',
                      borderRadius: '8px',
                      backgroundColor: stornoLoading ? '#ccc' : '#ff9800',
                      color: '#fff',
                      border: 'none',
                      fontSize: '14px',
                      fontWeight: 'bold',
                      cursor: stornoLoading ? 'not-allowed' : 'pointer',
                      boxShadow: stornoLoading ? 'none' : '0 2px 8px rgba(255, 152, 0, 0.3)'
                    }}
                  >
                    {stornoLoading ? 'Caut factura…' : 'Stornează factura'}
                  </button>
                ) : (
                  <div style={{
                    padding: '16px',
                    backgroundColor: '#fff',
                    border: '1px solid #e0e0e0',
                    borderRadius: '10px'
                  }}>
                    <p style={{ fontSize: '14px', color: '#333', marginBottom: '12px', fontWeight: 'bold' }}>
                      Storno pentru comanda {dataToDisplay.numarComanda}
                    </p>
                    {stornoDetectMsg && (
                      <div style={{
                        padding: '10px 12px',
                        backgroundColor: '#fff8e1',
                        border: '1px solid #ffe082',
                        borderRadius: '8px',
                        color: '#8d6e00',
                        fontSize: '13px',
                        marginBottom: '12px'
                      }}>
                        {stornoDetectMsg}
                      </div>
                    )}
                    {!stornoConfigured && (
                      <div style={{
                        padding: '10px 12px',
                        backgroundColor: '#e3f2fd',
                        border: '1px solid #90caf9',
                        borderRadius: '8px',
                        color: '#1565c0',
                        fontSize: '13px',
                        marginBottom: '12px'
                      }}>
                        Mod DEMO — SmartBill nu e configurat, nu se stornează real.
                      </div>
                    )}
                    <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginBottom: '14px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '6px', fontWeight: 'bold' }}>
                          Serie factură
                        </label>
                        <input
                          type="text"
                          value={stornoSerie}
                          onChange={(e) => setStornoSerie(e.target.value)}
                          placeholder="ex: MXX"
                          style={{
                            width: '120px',
                            padding: '10px',
                            borderRadius: '8px',
                            border: '1px solid #e0e0e0',
                            fontSize: '14px',
                            fontFamily: 'monospace',
                            outline: 'none'
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#666', marginBottom: '6px', fontWeight: 'bold' }}>
                          Număr factură
                        </label>
                        <input
                          type="text"
                          value={stornoNumar}
                          onChange={(e) => setStornoNumar(e.target.value)}
                          placeholder="ex: 54575"
                          style={{
                            width: '140px',
                            padding: '10px',
                            borderRadius: '8px',
                            border: '1px solid #e0e0e0',
                            fontSize: '14px',
                            fontFamily: 'monospace',
                            outline: 'none'
                          }}
                        />
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                      <button
                        onClick={handleStornoExecute}
                        disabled={stornoLoading}
                        style={{
                          padding: '12px 24px',
                          borderRadius: '8px',
                          backgroundColor: stornoLoading ? '#ccc' : '#f44336',
                          color: '#fff',
                          border: 'none',
                          fontSize: '14px',
                          fontWeight: 'bold',
                          cursor: stornoLoading ? 'not-allowed' : 'pointer'
                        }}
                      >
                        {stornoLoading ? 'Se stornează…' : `Confirmă stornarea facturii ${stornoSerie} ${stornoNumar}`.trim()}
                      </button>
                      <button
                        onClick={() => { setStornoOpen(false); setStornoError(null) }}
                        disabled={stornoLoading}
                        style={{
                          padding: '12px 24px',
                          borderRadius: '8px',
                          backgroundColor: '#e0e0e0',
                          color: '#333',
                          border: 'none',
                          fontSize: '14px',
                          fontWeight: 'bold',
                          cursor: stornoLoading ? 'not-allowed' : 'pointer'
                        }}
                      >
                        Renunță
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* AWB și documente */}
        <div style={{
          backgroundColor: '#f9f9f9',
          borderRadius: '12px',
          padding: '24px',
          marginBottom: '24px'
        }}>
          <h2 style={{
            fontSize: '18px',
            fontWeight: 'bold',
            marginBottom: '20px',
            color: '#333'
          }}>
            AWB și documente
          </h2>
          <div style={{ marginBottom: '20px' }}>
            <label style={{
              display: 'block',
              fontSize: '12px',
              color: '#666',
              marginBottom: '6px',
              fontWeight: 'bold'
            }}>
              Număr AWB
            </label>
            {isEditMode ? (
              <input
                type="text"
                value={editedData.awbNumber || ''}
                onChange={(e) => setEditedData({
                  ...editedData,
                  awbNumber: e.target.value
                })}
                placeholder="Introdu număr AWB"
                style={{
                  width: '100%',
                  padding: '10px',
                  borderRadius: '8px',
                  border: '1px solid #e0e0e0',
                  fontSize: '14px',
                  outline: 'none',
                  boxSizing: 'border-box'
                }}
              />
            ) : (
              <div style={{
                padding: '10px',
                backgroundColor: '#fff',
                borderRadius: '8px',
                fontSize: '14px',
                fontWeight: 'bold',
                border: '1px solid #e0e0e0',
                minHeight: '40px',
                color: dataToDisplay.awbNumber ? '#333' : '#999'
              }}>
                {dataToDisplay.awbNumber || '(necompletat)'}
              </div>
            )}
          </div>
          {dataToDisplay.awbNumber && (
            <div style={{ marginBottom: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                <h3 style={{ fontSize: '14px', fontWeight: 'bold', color: '#333', margin: 0 }}>
                  Tracking SameDay
                </h3>
                <button
                  type="button"
                  onClick={refreshTracking}
                  disabled={trackingLoading}
                  style={{
                    padding: '8px 14px',
                    borderRadius: '8px',
                    border: '1px solid #26a69a',
                    backgroundColor: trackingLoading ? '#f5f5f5' : '#fff',
                    color: '#26a69a',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: trackingLoading ? 'not-allowed' : 'pointer',
                  }}
                >
                  {trackingLoading ? 'Verific…' : (tracking ? 'Reîmprospătează' : 'Verifică tracking')}
                </button>
              </div>
              {trackingError && (
                <div style={{ padding: '10px', backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', color: '#dc2626', fontSize: '13px', marginBottom: '10px' }}>
                  {trackingError}
                </div>
              )}
              {trackingMsg && (
                <div style={{ padding: '10px', backgroundColor: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '8px', color: '#065f46', fontSize: '13px', marginBottom: '10px' }}>
                  {trackingMsg}
                </div>
              )}
              {tracking && (
                <div style={{ backgroundColor: '#fff', borderRadius: '8px', border: '1px solid #e0e0e0', padding: '14px' }}>
                  {tracking.expeditionStatus ? (
                    <div style={{ fontSize: '13px', color: '#333', marginBottom: tracking.history.length ? '12px' : 0 }}>
                      <strong>Status curier:</strong> {tracking.expeditionStatus}
                      {typeof tracking.expeditionStatusId === 'number' && (
                        <span style={{ color: '#999' }}> (id {tracking.expeditionStatusId})</span>
                      )}
                    </div>
                  ) : (
                    <div style={{ fontSize: '13px', color: '#666' }}>
                      AWB necunoscut la curier sau fără evenimente încă.
                    </div>
                  )}
                  {tracking.history.length > 0 && (
                    <ol style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                      {tracking.history.map((ev, i) => (
                        <li key={`${ev.statusDate}-${i}`} style={{
                          fontSize: '13px',
                          color: '#333',
                          padding: '8px 0',
                          borderTop: i === 0 ? 'none' : '1px solid #f0f0f0',
                        }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 'bold' }}>{ev.status || '—'}</span>
                            <span style={{ color: '#666' }}>
                              {ev.statusDate ? new Date(ev.statusDate).toLocaleString('ro-RO') : ''}
                            </span>
                          </div>
                          {ev.transitLocation && (
                            <div style={{ color: '#888', marginTop: '2px' }}>{ev.transitLocation}</div>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}
            </div>
          )}
          {(dataToDisplay.shippingReceiptPhoto || dataToDisplay.packageLabelPhoto) && (
            <div>
              <p style={{
                fontSize: '14px',
                fontWeight: 'bold',
                marginBottom: '12px',
                color: '#333'
              }}>
                Documente încărcate:
              </p>
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                {dataToDisplay.shippingReceiptPhoto && (
                  <div>
                    <p style={{
                      fontSize: '12px',
                      color: '#666',
                      marginBottom: '4px',
                      fontWeight: 'bold'
                    }}>
                      Chitanță expediere
                    </p>
                    <img
                      src={dataToDisplay.shippingReceiptPhoto}
                      alt="Chitanță"
                      style={{
                        maxWidth: '200px',
                        border: '1px solid #e0e0e0',
                        borderRadius: '8px',
                        padding: '8px',
                        backgroundColor: '#fff'
                      }}
                    />
                  </div>
                )}
                {dataToDisplay.packageLabelPhoto && (
                  <div>
                    <p style={{
                      fontSize: '12px',
                      color: '#666',
                      marginBottom: '4px',
                      fontWeight: 'bold'
                    }}>
                      Etichetă colet
                    </p>
                    <img
                      src={dataToDisplay.packageLabelPhoto}
                      alt="Etichetă"
                      style={{
                        maxWidth: '200px',
                        border: '1px solid #e0e0e0',
                        borderRadius: '8px',
                        padding: '8px',
                        backgroundColor: '#fff'
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Semnătură și QR Code */}
        <div style={{
          backgroundColor: '#f9f9f9',
          borderRadius: '12px',
          padding: '24px',
          marginBottom: '24px'
        }}>
          <h2 style={{
            fontSize: '18px',
            fontWeight: 'bold',
            marginBottom: '20px',
            color: '#333'
          }}>
            Semnătură și QR Code
          </h2>
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: '24px'
          }}>
            {dataToDisplay.signature && (
              <div>
                <p style={{
                  fontSize: '12px',
                  color: '#666',
                  marginBottom: '8px',
                  fontWeight: 'bold'
                }}>
                  Semnătură client
                </p>
                <img
                  src={dataToDisplay.signature}
                  alt="Semnătură"
                  style={{
                    maxWidth: '100%',
                    border: '1px solid #e0e0e0',
                    borderRadius: '8px',
                    padding: '8px',
                    backgroundColor: '#fff'
                  }}
                />
              </div>
            )}
            {dataToDisplay.qrCodeData && (
              <div>
                <p style={{
                  fontSize: '12px',
                  color: '#666',
                  marginBottom: '8px',
                  fontWeight: 'bold'
                }}>
                  QR Code
                </p>
                <img
                  src={dataToDisplay.qrCodeData}
                  alt="QR Code"
                  style={{
                    maxWidth: '200px',
                    border: '1px solid #e0e0e0',
                    borderRadius: '8px',
                    padding: '8px',
                    backgroundColor: '#fff'
                  }}
                />
                <p style={{
                  fontSize: '12px',
                  marginTop: '8px',
                  color: '#666'
                }}>
                  Link: /admin/returns/{dataToDisplay.idRetur}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

    </div>
  )
}
