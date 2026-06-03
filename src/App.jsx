import { useState, useEffect, useRef, useCallback } from 'react'

/* ── Telegram WebApp SDK ── */
const tg = window.Telegram?.WebApp

/* ── Config ── */
const API_BASE      = import.meta.env.VITE_API_URL || 'http://localhost:5000'
const SEND_INTERVAL = 10_000   // 10 sekund
const MAX_QUEUE     = 50       // offline queue

/* ── Helpers ── */
const fmtSpeed   = s => s != null ? `${Math.round(s * 3.6)} km/h` : '—'
const fmtCoord   = n => n != null ? n.toFixed(6) : '—'
const fmtTime    = d => d ? new Date(d).toLocaleTimeString('uz-UZ') : '—'
const fmtAccuracy = a => a != null ? `±${Math.round(a)}m` : '—'

/* ── Status colors ── */
const STATUS = {
  idle:        { color:'#888',    bg:'#1a1a1a', text:'Tayyor',        icon:'⏸' },
  requesting:  { color:'#f0883e', bg:'#1a0f00', text:'GPS so\'rayapti', icon:'🔍' },
  tracking:    { color:'#3fb950', bg:'#001a00', text:'Tracking ON',   icon:'🟢' },
  error:       { color:'#f85149', bg:'#1a0000', text:'Xato',          icon:'❌' },
  offline:     { color:'#888',    bg:'#111',    text:'Internet yo\'q', icon:'📡' },
}

export default function App() {
  const [trackStatus,  setTrackStatus]  = useState('idle')
  const [gpsData,      setGpsData]      = useState(null)    // latest position
  const [lastSent,     setLastSent]     = useState(null)    // last successful send time
  const [sendCount,    setSendCount]    = useState(0)
  const [queueSize,    setQueueSize]    = useState(0)
  const [errorMsg,     setErrorMsg]     = useState('')
  const [isOnline,     setIsOnline]     = useState(navigator.onLine)
  const [driverInfo,   setDriverInfo]   = useState(null)

  const watchIdRef   = useRef(null)
  const intervalRef  = useRef(null)
  const latestPosRef = useRef(null)
  const queueRef     = useRef([])        // offline queue

  /* ── Init Telegram WebApp ── */
  useEffect(() => {
    if (tg) {
      tg.ready()
      tg.expand()
      tg.enableClosingConfirmation()

      // Get driver info from initData
      const user = tg.initDataUnsafe?.user
      if (user) {
        setDriverInfo({
          telegramId: user.id,
          name:       `${user.first_name} ${user.last_name || ''}`.trim(),
          username:   user.username || '',
        })
      }
    }

    // Online/offline events
    const onOnline  = () => { setIsOnline(true);  flushQueue() }
    const onOffline = () =>   setIsOnline(false)
    window.addEventListener('online',  onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online',  onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [])

  /* ── Cleanup on unmount ── */
  useEffect(() => {
    return () => { stopTracking() }
  }, [])

  /* ── Send location to server ── */
  const sendLocation = useCallback(async (pos, telegramId) => {
    const payload = {
      telegramId:  String(telegramId || driverInfo?.telegramId || 'demo'),
      latitude:    pos.coords.latitude,
      longitude:   pos.coords.longitude,
      speed:       pos.coords.speed,
      heading:     pos.coords.heading,
      accuracy:    pos.coords.accuracy,
      updatedAt:   new Date().toISOString(),
      initData:    tg?.initData || '',
    }

    if (!isOnline) {
      // Queue for later
      if (queueRef.current.length < MAX_QUEUE) {
        queueRef.current.push(payload)
        setQueueSize(queueRef.current.length)
      }
      return false
    }

    try {
      const res = await fetch(`${API_BASE}/api/driver/live-location`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify(payload),
        signal:  AbortSignal.timeout(8000),
      })
      if (res.ok) {
        setLastSent(new Date())
        setSendCount(c => c + 1)
        setErrorMsg('')
        return true
      }
    } catch (e) {
      // Network error — queue it
      if (queueRef.current.length < MAX_QUEUE) {
        queueRef.current.push(payload)
        setQueueSize(queueRef.current.length)
      }
    }
    return false
  }, [isOnline, driverInfo])

  /* ── Flush offline queue ── */
  const flushQueue = useCallback(async () => {
    const q = [...queueRef.current]
    if (!q.length) return
    queueRef.current = []
    setQueueSize(0)
    for (const payload of q) {
      try {
        await fetch(`${API_BASE}/api/driver/live-location`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify(payload),
          signal:  AbortSignal.timeout(5000),
        })
      } catch {}
    }
  }, [])

  /* ── Start tracking ── */
  function startTracking() {
    if (!navigator.geolocation) {
      setErrorMsg("Brauzer geolokatsiyani qo'llab-quvvatlamaydi!")
      setTrackStatus('error')
      return
    }

    setTrackStatus('requesting')
    setErrorMsg('')

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        latestPosRef.current = pos
        setGpsData({
          lat:      pos.coords.latitude,
          lon:      pos.coords.longitude,
          speed:    pos.coords.speed,
          heading:  pos.coords.heading,
          accuracy: pos.coords.accuracy,
        })
        setTrackStatus('tracking')
      },
      (err) => {
        let msg = 'GPS xatosi'
        if (err.code === 1) msg = "GPS ruxsati rad etildi! Sozlamalarda ruxsat bering."
        if (err.code === 2) msg = "GPS signali topilmadi. Ochiq joyga chiqing."
        if (err.code === 3) msg = "GPS vaqt tugadi. Qayta urinmoqda..."
        setErrorMsg(msg)
        setTrackStatus(err.code === 1 ? 'error' : 'requesting')
        // Retry after 5s for codes 2 and 3
        if (err.code !== 1) {
          setTimeout(() => { if (watchIdRef.current !== null) startTracking() }, 5000)
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
    )

    // Send every 10 seconds
    intervalRef.current = setInterval(() => {
      const pos = latestPosRef.current
      const tid = driverInfo?.telegramId
      if (pos && tid) {
        sendLocation(pos, tid)
      }
    }, SEND_INTERVAL)
  }

  /* ── Stop tracking ── */
  async function stopTracking() {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current)
      watchIdRef.current = null
    }
    if (intervalRef.current) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }

    // Notify server driver is offline
    try {
      const tid = driverInfo?.telegramId
      if (tid) {
        await fetch(`${API_BASE}/api/driver/offline`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ telegramId: tid }),
        })
      }
    } catch {}

    setTrackStatus('idle')
    latestPosRef.current = null
  }

  async function handleToggle() {
    if (trackStatus === 'tracking' || trackStatus === 'requesting') {
      await stopTracking()
    } else {
      startTracking()
    }
  }

  /* ── Yandex Maps link ── */
  const mapsUrl = gpsData
    ? `https://yandex.com/maps/?ll=${gpsData.lon},${gpsData.lat}&z=16&pt=${gpsData.lon},${gpsData.lat},pm2rdm`
    : null

  const sts    = STATUS[trackStatus] || STATUS.idle
  const isOn   = trackStatus === 'tracking' || trackStatus === 'requesting'

  /* ── RENDER ── */
  return (
    <div style={{
      minHeight:      '100vh',
      background:     sts.bg,
      display:        'flex',
      flexDirection:  'column',
      alignItems:     'center',
      padding:        '20px 16px',
      fontFamily:     "-apple-system, 'Segoe UI', sans-serif",
      color:          '#e6edf3',
      transition:     'background 0.5s ease',
    }}>

      {/* Header */}
      <div style={{ width:'100%', maxWidth:400, marginBottom:24 }}>
        <div style={{ fontSize:13, color:'#888', textAlign:'center', marginBottom:4 }}>
          🚗 Driver Tracking WebApp
        </div>
        {driverInfo && (
          <div style={{ textAlign:'center', fontSize:15, fontWeight:700, color:sts.color }}>
            {driverInfo.name}
            {driverInfo.username && <span style={{color:'#888',fontWeight:400}}> @{driverInfo.username}</span>}
          </div>
        )}
      </div>

      {/* Big Status Card */}
      <div style={{
        width:'100%', maxWidth:400,
        background:'rgba(255,255,255,.05)',
        border:`2px solid ${sts.color}`,
        borderRadius:20, padding:28, marginBottom:20,
        textAlign:'center',
        boxShadow:`0 0 30px ${sts.color}33`,
        transition:'all 0.4s ease',
      }}>
        <div style={{ fontSize:52, marginBottom:8, lineHeight:1 }}>
          {sts.icon}
        </div>
        <div style={{ fontSize:22, fontWeight:800, color:sts.color, marginBottom:4 }}>
          {sts.text}
        </div>
        {errorMsg && (
          <div style={{ fontSize:12, color:'#f85149', marginTop:8, lineHeight:1.5 }}>
            {errorMsg}
          </div>
        )}
        {trackStatus === 'tracking' && (
          <div style={{ fontSize:12, color:'#888', marginTop:6 }}>
            So'nggi yuborish: {fmtTime(lastSent)} · Jami: {sendCount} ta
          </div>
        )}
      </div>

      {/* GPS Data */}
      {gpsData && (
        <div style={{
          width:'100%', maxWidth:400,
          background:'rgba(255,255,255,.04)',
          border:'1px solid #30363d',
          borderRadius:14, padding:16, marginBottom:20,
        }}>
          <div style={{ fontSize:11, color:'#888', textTransform:'uppercase', letterSpacing:'.6px', marginBottom:12, fontWeight:700 }}>
            📍 GPS Ma'lumotlari
          </div>
          {[
            ['Latitude',  fmtCoord(gpsData.lat)],
            ['Longitude', fmtCoord(gpsData.lon)],
            ['Tezlik',    fmtSpeed(gpsData.speed)],
            ['Aniqlik',   fmtAccuracy(gpsData.accuracy)],
          ].map(([k, v]) => (
            <div key={k} style={{ display:'flex', justifyContent:'space-between', padding:'5px 0', borderBottom:'1px solid #21262d', fontSize:13 }}>
              <span style={{ color:'#888' }}>{k}</span>
              <span style={{ fontWeight:700, fontFamily:'monospace', color:'#e6edf3' }}>{v}</span>
            </div>
          ))}
          {mapsUrl && (
            <a href={mapsUrl} target="_blank" rel="noopener noreferrer"
              style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:6, marginTop:12, padding:'8px', borderRadius:8, background:'rgba(47,129,247,.15)', color:'#58a6ff', fontSize:12, fontWeight:700, textDecoration:'none' }}>
              🗺️ Yandex Maps'da ko'rish
            </a>
          )}
        </div>
      )}

      {/* Status indicators */}
      <div style={{
        width:'100%', maxWidth:400,
        display:'flex', gap:10, marginBottom:24,
      }}>
        {[
          { lbl:'Internet', ok:isOnline,              icon:isOnline?'🌐':'📡' },
          { lbl:'GPS',      ok:trackStatus==='tracking', icon:'📍' },
          { lbl:`Queue: ${queueSize}`, ok:queueSize===0, icon:'📤' },
        ].map(s => (
          <div key={s.lbl} style={{
            flex:1, padding:'8px 4px', borderRadius:10, textAlign:'center',
            background:s.ok?'rgba(63,185,80,.1)':'rgba(248,81,73,.1)',
            border:`1px solid ${s.ok?'rgba(63,185,80,.3)':'rgba(248,81,73,.3)'}`,
          }}>
            <div style={{ fontSize:16 }}>{s.icon}</div>
            <div style={{ fontSize:10, color:s.ok?'#3fb950':'#f85149', fontWeight:700, marginTop:2 }}>{s.lbl}</div>
          </div>
        ))}
      </div>

      {/* Main Button */}
      <button
        onClick={handleToggle}
        disabled={trackStatus === 'requesting'}
        style={{
          width:'100%', maxWidth:400,
          padding:'18px',
          borderRadius:16,
          border:'none',
          fontSize:17,
          fontWeight:800,
          cursor: trackStatus === 'requesting' ? 'not-allowed' : 'pointer',
          background: isOn
            ? 'linear-gradient(135deg, #f85149, #da3633)'
            : 'linear-gradient(135deg, #3fb950, #238636)',
          color:'#fff',
          boxShadow: isOn
            ? '0 4px 20px rgba(248,81,73,.4)'
            : '0 4px 20px rgba(63,185,80,.4)',
          transition:'all 0.3s ease',
          transform: trackStatus === 'requesting' ? 'scale(.98)' : 'scale(1)',
          letterSpacing:'.3px',
        }}
      >
        {trackStatus === 'idle'       && '🚖 Ishni boshlash / Tracking ON'}
        {trackStatus === 'requesting' && '🔍 GPS aniqlanmoqda...'}
        {trackStatus === 'tracking'   && '⛔ Tracking OFF — To\'xtatish'}
        {trackStatus === 'error'      && '🔄 Qayta urinish'}
      </button>

      {/* Info text */}
      <div style={{ marginTop:16, fontSize:11, color:'#555', textAlign:'center', maxWidth:340, lineHeight:1.7 }}>
        {isOn
          ? `Har ${SEND_INTERVAL/1000} sekundda joylashuv yuborilmoqda.\nWebApp yopilsa tracking to'xtaydi.`
          : "Tugmani bosing — GPS tracking boshlanadi va admin xaritada sizni ko'radi."
        }
      </div>

      {/* Version */}
      <div style={{ marginTop:'auto', paddingTop:20, fontSize:10, color:'#333' }}>
        Dispecher v1.0 · Driver WebApp
      </div>
    </div>
  )
}
