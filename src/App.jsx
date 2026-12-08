import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'

// Languages offered in the dropdown. The "value" is the BCP-47 code that the
// Web Speech API understands (language-region).
const LANGUAGES = [
  { value: 'en-US', label: 'English (United States)' },
  { value: 'en-GB', label: 'English (United Kingdom)' },
  { value: 'en-IN', label: 'English (India)' },
  { value: 'hi-IN', label: 'Hindi' },
  { value: 'bn-IN', label: 'Bengali' },
  { value: 'ta-IN', label: 'Tamil' },
  { value: 'te-IN', label: 'Telugu' },
  { value: 'es-ES', label: 'Spanish' },
  { value: 'fr-FR', label: 'French' },
  { value: 'de-DE', label: 'German' },
  { value: 'pt-BR', label: 'Portuguese (Brazil)' },
  { value: 'zh-CN', label: 'Chinese (Mandarin)' },
  { value: 'ja-JP', label: 'Japanese' },
  { value: 'ko-KR', label: 'Korean' },
  { value: 'ar-SA', label: 'Arabic' },
  { value: 'ru-RU', label: 'Russian' },
]

// localStorage key used to keep the transcript across page reloads.
const SEGMENTS_STORAGE_KEY = 'livecaption:segments'

// Fallback duration for the last caption when building timed subtitle files.
const DEFAULT_SEGMENT_DURATION_MS = 2000

// Conversation Rescue Mode: how much recent conversation to keep in the panel.
const RESCUE_WINDOW_MS = 30000

// Ready-made phrases so the user can ask for help with one tap.
const RESCUE_PHRASES = [
  "I didn't catch that. Please repeat.",
  'Please speak slowly.',
  'Please face me while speaking.',
  'Could you type your response?',
]

// Read previously saved captions. Saving is best-effort, so any failure
// (private mode, corrupted data, quota) simply yields an empty transcript.
function loadSavedSegments() {
  try {
    if (typeof window === 'undefined') return []
    const raw = window.localStorage.getItem(SEGMENTS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item) =>
        item && typeof item.text === 'string' && typeof item.time === 'number',
    )
  } catch {
    return []
  }
}

// mm:ss for the on-screen transcript history.
function formatClock(milliseconds) {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

// HH:MM:SS,mmm (SRT) or HH:MM:SS.mmm (WebVTT) for subtitle files.
function formatTimestamp(milliseconds, separator = ',') {
  const total = Math.max(0, Math.floor(milliseconds))
  const hours = Math.floor(total / 3600000)
  const minutes = Math.floor((total % 3600000) / 60000)
  const seconds = Math.floor((total % 60000) / 1000)
  const millis = total % 1000
  const pad = (value, length = 2) => String(value).padStart(length, '0')
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(millis, 3)}`
}

// Timestamp used in downloaded file names.
function formatFileStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

// Plain text export: "[mm:ss] caption" per line.
function buildPlainText(segments) {
  return segments
    .map((segment) => `[${formatClock(segment.time)}] ${segment.text}`)
    .join('\n')
}

// SRT subtitle export.
function buildSrt(segments) {
  return segments
    .map((segment, index) => {
      const start = segment.time
      const nextEnd =
        index + 1 < segments.length
          ? segments[index + 1].time
          : segment.time + DEFAULT_SEGMENT_DURATION_MS
      // Keep cues valid even if two captions share a timestamp.
      const end = Math.max(nextEnd, start + 1)
      return `${index + 1}\n${formatTimestamp(start, ',')} --> ${formatTimestamp(
        end,
        ',',
      )}\n${segment.text}\n`
    })
    .join('\n')
}

// WebVTT subtitle export.
function buildVtt(segments) {
  const cues = segments.map((segment, index) => {
    const start = segment.time
    const nextEnd =
      index + 1 < segments.length
        ? segments[index + 1].time
        : segment.time + DEFAULT_SEGMENT_DURATION_MS
    // Keep cues valid even if two captions share a timestamp.
    const end = Math.max(nextEnd, start + 1)
    return `${formatTimestamp(start, '.')} --> ${formatTimestamp(end, '.')}\n${segment.text}`
  })
  return `WEBVTT\n\n${cues.join('\n\n')}\n`
}

// HH:MM:SS wall-clock label used by the board timeline.
function formatWallClock(milliseconds) {
  const date = new Date(milliseconds)
  const pad = (value) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/* =========================================================
   On-device accessibility insights.
   Everything below runs locally in the browser. There is no
   AI service and no network call. The Web Speech API used
   here does not reliably expose word-level confidence, so
   these helpers rely on transparent language rules and every
   result is presented as a hint, never as a correction.
   ========================================================= */

// Tabs for the insights workspace. "transcript" keeps the original view.
const PANELS = [
  { id: 'transcript', label: 'Transcript' },
  { id: 'gaps', label: 'Gap detector' },
  { id: 'board', label: 'Board sync' },
]

// --- Feature 1: Meaning Gap Detector ---

// Words that rarely end a complete sentence, so a caption finishing on one of
// them is likely to have been cut off.
const HANGING_WORDS = new Set([
  'and', 'or', 'but', 'nor', 'so', 'because', 'since', 'if', 'when', 'while',
  'whereas', 'though', 'although', 'unless', 'until', 'that', 'which', 'who',
  'whom', 'whose', 'where', 'whether', 'the', 'a', 'an', 'this', 'these',
  'those', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'about',
  'into', 'onto', 'over', 'under', 'between', 'through', 'during', 'before',
  'after', 'as', 'than', 'then', 'my', 'your', 'his', 'her', 'its', 'our',
  'their', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'do',
  'does', 'did', 'have', 'has', 'had', 'will', 'would', 'can', 'could',
  'should', 'shall', 'may', 'might', 'must', 'not', 'very', 'really', 'just',
  'also', 'too', 'please', 'want', 'wants', 'wanted', 'need', 'needs', 'needed',
  'going', 'gonna', 'like',
])

// Short utterances that are complete on their own, so they are not flagged.
const SHORT_COMPLETE = new Set([
  'okay', 'ok', 'yes', 'yeah', 'yep', 'no', 'nope', 'sure', 'right', 'correct',
  'hello', 'hi', 'hey', 'thanks', 'thank you', 'bye', 'goodbye', 'sorry',
  'wait', 'stop', 'go', 'maybe', 'exactly', 'agreed', 'got it', 'i see',
  'i know', 'alright', 'all right', 'sounds good', 'no problem',
])

// The heuristic needs the recognizer's punctuation, which we only trust for
// English. Other languages simply get no gap flags rather than false alarms.
function supportsGapHeuristics(language) {
  return typeof language === 'string' && language.toLowerCase().startsWith('en')
}

function hasImmediateRepetition(words) {
  for (let i = 1; i < words.length; i += 1) {
    if (words[i].length >= 3 && words[i] === words[i - 1]) return true
  }
  return false
}

// Returns { messages, strong } for a caption, or null when it looks fine.
// `strong` marks the clearest signal (a sentence that seems cut off).
function detectGap(text) {
  const trimmed = (text || '').trim()
  if (!trimmed) return null

  const words = trimmed.split(/\s+/)
  const normalized = words.map((word) => word.toLowerCase().replace(/[^a-z']/g, ''))
  const lastWord = normalized[normalized.length - 1] || ''
  const hasTerminal = /[.!?…]["')\]]?$/.test(trimmed)
  const messages = []
  let strong = false

  if (!hasTerminal && HANGING_WORDS.has(lastWord)) {
    messages.push('This sentence may be incomplete.')
    strong = true
  } else if (
    !hasTerminal &&
    words.length <= 2 &&
    !SHORT_COMPLETE.has(normalized.join(' ').trim())
  ) {
    messages.push('This may be a partial caption.')
  }

  if (hasImmediateRepetition(normalized)) {
    messages.push('Some words may be unclear.')
  }

  return messages.length > 0 ? { messages, strong } : null
}

// --- Feature 2: Caption + Board Sync storage (IndexedDB, local only) ---

const BOARD_DB_NAME = 'livecaption-board'
const BOARD_DB_VERSION = 1
const BOARD_STORE_NAME = 'snapshots'
const BOARD_MAX_SNAPSHOTS = 30

function openBoardDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexeddb-unavailable'))
      return
    }
    const request = indexedDB.open(BOARD_DB_NAME, BOARD_DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(BOARD_STORE_NAME)) {
        db.createObjectStore(BOARD_STORE_NAME, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function boardLoadAll() {
  const db = await openBoardDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOARD_STORE_NAME, 'readonly')
    const request = tx.objectStore(BOARD_STORE_NAME).getAll()
    request.onsuccess = () => resolve(request.result || [])
    request.onerror = () => reject(request.error)
  })
}

async function boardPut(record) {
  const db = await openBoardDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOARD_STORE_NAME, 'readwrite')
    tx.objectStore(BOARD_STORE_NAME).put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

async function boardDelete(id) {
  const db = await openBoardDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BOARD_STORE_NAME, 'readwrite')
    tx.objectStore(BOARD_STORE_NAME).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

// Shrink large photos before storing them so browser storage stays reasonable.
// Falls back to the original data URL if anything goes wrong.
async function prepareBoardImage(file, maxDimension = 1600) {
  const dataUrl = await fileToDataUrl(file)
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('image-load-failed'))
      img.src = dataUrl
    })
    const scale = Math.min(1, maxDimension / Math.max(image.width, image.height))
    if (scale >= 1) return dataUrl

    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.width * scale)
    canvas.height = Math.round(image.height * scale)
    const context = canvas.getContext('2d')
    if (!context) return dataUrl
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.82)
  } catch {
    return dataUrl
  }
}

function App() {
  // Is the Web Speech API available in this browser?
  const [isSupported] = useState(() => {
    if (typeof window === 'undefined') return false
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition)
  })

  // UI state
  const [isListening, setIsListening] = useState(false)
  const [finalTranscript, setFinalTranscript] = useState('')
  const [interimTranscript, setInterimTranscript] = useState('')
  const [language, setLanguage] = useState('en-US')
  const [fontSize, setFontSize] = useState(32)
  const [highContrast, setHighContrast] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  // Timestamped transcript entries that back the save/export feature.
  const [segments, setSegments] = useState(loadSavedSegments)
  const [copyStatus, setCopyStatus] = useState('')

  // Conversation Rescue Mode state (kept in memory only).
  const [rescueOpen, setRescueOpen] = useState(false)
  // Ticked once a second while the panel is open so the rolling 30-second
  // window stays accurate even if nobody is currently speaking.
  const [rescueClock, setRescueClock] = useState(() => Date.now())
  // Message shown prominently to both people (a quick card or a typed reply).
  const [rescueMessage, setRescueMessage] = useState('')
  // What the hearing person is typing.
  const [rescueDraft, setRescueDraft] = useState('')
  // Segments the user flagged from the Gap detector to revisit in Rescue Mode.
  const [savedForReview, setSavedForReview] = useState([])

  // Which insights tab is showing (keeps the main caption screen uncluttered).
  const [activePanel, setActivePanel] = useState('transcript')

  // Caption + Board Sync snapshots (stored locally; see storageMode).
  const [snapshots, setSnapshots] = useState([])
  const [boardStatus, setBoardStatus] = useState('')
  // 'indexeddb' when photos persist in the browser, 'memory' as a fallback.
  const [boardStorageMode, setBoardStorageMode] = useState('indexeddb')

  // Refs
  const recognitionRef = useRef(null)
  const shouldListenRef = useRef(false)
  const captionsRef = useRef(null)
  const rescuePanelRef = useRef(null)
  const boardInputRef = useRef(null)
  // When the current listening session began, used for caption timestamps.
  const sessionStartRef = useRef(null)

  // Create the speech recognition object once, and wire up its events.
  useEffect(() => {
    if (!isSupported) return

    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition
    const recognition = new SpeechRecognition()

    // Keep listening until the user presses Stop.
    recognition.continuous = true
    // Show words while the user is still speaking (not only after they pause).
    recognition.interimResults = true
    recognition.lang = language

    recognition.onresult = (event) => {
      let interim = ''
      let final = ''
      // Loop only over the new results since the last event.
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const text = event.results[i][0].transcript
        if (event.results[i].isFinal) {
          final += text
        } else {
          interim += text
        }
      }
      if (final) {
        setFinalTranscript((previous) => `${previous}${final} `)

        // Store a timestamped copy for saving and export. The live captions
        // above keep using the original string, so their behaviour is unchanged.
        const trimmed = final.trim()
        if (trimmed) {
          const elapsed = Math.max(
            0,
            Date.now() - (sessionStartRef.current ?? Date.now()),
          )
          const segmentId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          setSegments((previous) => [
            ...previous,
            {
              id: segmentId,
              text: trimmed,
              time: elapsed,
            },
          ])
        }
      }
      setInterimTranscript(interim)
    }

    recognition.onerror = (event) => {
      // These are harmless and happen constantly; ignore them.
      if (event.error === 'no-speech' || event.error === 'aborted') return

      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        shouldListenRef.current = false
        setIsListening(false)
        setErrorMessage(
          'Microphone access was blocked. Please allow microphone permission in your browser and try again.',
        )
        return
      }

      setErrorMessage(`Speech recognition error: ${event.error}`)
    }

    // Chrome stops listening after a pause. If the user has not pressed Stop,
    // automatically start it again so captions keep flowing.
    recognition.onend = () => {
      if (shouldListenRef.current) {
        try {
          recognition.start()
        } catch {
          // Already started; safe to ignore.
        }
      } else {
        setIsListening(false)
      }
    }

    recognitionRef.current = recognition

    return () => {
      shouldListenRef.current = false
      try {
        recognition.stop()
      } catch {
        // Ignore; nothing was running.
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSupported])

  // Apply the selected language to the recognizer.
  useEffect(() => {
    if (recognitionRef.current) {
      recognitionRef.current.lang = language
    }
  }, [language])

  // Keep the newest caption in view as text grows.
  useEffect(() => {
    if (captionsRef.current) {
      captionsRef.current.scrollTop = captionsRef.current.scrollHeight
    }
  }, [finalTranscript, interimTranscript])

  // Persist the transcript so it survives a page refresh. Best-effort.
  useEffect(() => {
    try {
      window.localStorage.setItem(SEGMENTS_STORAGE_KEY, JSON.stringify(segments))
    } catch {
      // Storage may be unavailable (private mode, quota); ignore.
    }
  }, [segments])

  // Clear the "copied" confirmation after a moment.
  useEffect(() => {
    if (!copyStatus) return undefined
    const timer = window.setTimeout(() => setCopyStatus(''), 3000)
    return () => window.clearTimeout(timer)
  }, [copyStatus])

  // While the rescue panel is open, refresh the clock once a second so the
  // rolling 30-second window drops old captions even during quiet moments.
  useEffect(() => {
    if (!rescueOpen) return undefined
    setRescueClock(Date.now())
    const timer = window.setInterval(() => setRescueClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [rescueOpen])

  // Move focus into the panel when it opens so keyboard and screen-reader
  // users land on the rescue tools straight away.
  useEffect(() => {
    if (rescueOpen && rescuePanelRef.current) {
      rescuePanelRef.current.focus()
    }
  }, [rescueOpen])

  // Load any previously saved board snapshots from IndexedDB on first render.
  useEffect(() => {
    let cancelled = false
    boardLoadAll()
      .then((records) => {
        if (cancelled) return
        records.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
        setSnapshots(records)
        setBoardStorageMode('indexeddb')
      })
      .catch(() => {
        if (cancelled) return
        // IndexedDB unavailable (private mode, blocked): keep photos in memory.
        setBoardStorageMode('memory')
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Clear the board status line after a moment.
  useEffect(() => {
    if (!boardStatus) return undefined
    const timer = window.setTimeout(() => setBoardStatus(''), 5000)
    return () => window.clearTimeout(timer)
  }, [boardStatus])

  const handleStart = () => {
    if (!isSupported || !recognitionRef.current) return
    setErrorMessage('')
    setCopyStatus('')
    setInterimTranscript('')
    // Continue timestamps after any existing captions so exported subtitle
    // files stay in increasing order even across stop/start cycles.
    const lastTime = segments.length > 0 ? segments[segments.length - 1].time : 0
    sessionStartRef.current = Date.now() - lastTime
    shouldListenRef.current = true
    setIsListening(true)
    try {
      recognitionRef.current.start()
    } catch {
      // Thrown if it is already running; that is fine.
    }
  }

  const handleStop = () => {
    shouldListenRef.current = false
    setIsListening(false)
    setInterimTranscript('')
    try {
      recognitionRef.current?.stop()
    } catch {
      // Ignore.
    }
  }

  const handleClear = () => {
    setFinalTranscript('')
    setInterimTranscript('')
    // Also clear the saved transcript, its persisted copy, and saved review
    // items (board snapshots have their own per-item deletion).
    setSegments([])
    setSavedForReview([])
    setCopyStatus('')
  }

  const handleDownload = (format) => {
    if (segments.length === 0) return

    const builders = { txt: buildPlainText, srt: buildSrt, vtt: buildVtt }
    const mimeTypes = {
      txt: 'text/plain',
      srt: 'application/x-subrip',
      vtt: 'text/vtt',
    }

    const content = builders[format](segments)
    const blob = new Blob([content], {
      type: `${mimeTypes[format]};charset=utf-8`,
    })
    const url = URL.createObjectURL(blob)

    const link = document.createElement('a')
    link.href = url
    link.download = `livecaption-${formatFileStamp()}.${format}`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const handleCopy = async () => {
    if (segments.length === 0) return
    try {
      await navigator.clipboard.writeText(buildPlainText(segments))
      setCopyStatus('Transcript copied to clipboard.')
    } catch {
      setCopyStatus('Could not copy. Please use one of the download buttons.')
    }
  }

  // Conversation Rescue Mode handlers. Opening/closing the panel never touches
  // the recognizer, so listening continues uninterrupted behind the scenes.
  const handleOpenRescue = () => {
    setRescueMessage('')
    setRescueClock(Date.now())
    setRescueOpen(true)
  }

  const handleCloseRescue = () => {
    setRescueOpen(false)
  }

  const handlePhrase = (phrase) => {
    setRescueMessage(phrase)
  }

  const handleShowReply = (event) => {
    event.preventDefault()
    const text = rescueDraft.trim()
    if (!text) return
    setRescueMessage(text)
    setRescueDraft('')
  }

  // --- Insights workspace tab navigation (ARIA tabs pattern) ---
  const handleTabKeyDown = (event) => {
    const ids = PANELS.map((panel) => panel.id)
    const current = ids.indexOf(activePanel)
    let next = null
    if (event.key === 'ArrowRight') next = (current + 1) % ids.length
    else if (event.key === 'ArrowLeft') next = (current - 1 + ids.length) % ids.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = ids.length - 1
    if (next === null) return
    event.preventDefault()
    const id = ids[next]
    setActivePanel(id)
    const target = document.getElementById(`tab-${id}`)
    if (target) target.focus()
  }

  // --- Feature 1 handlers ---
  const handleRequestRepeat = () => {
    setRescueMessage("I didn't catch that. Please repeat.")
    setRescueClock(Date.now())
    setRescueOpen(true)
  }

  const handleSaveForReview = (segment) => {
    setSavedForReview((previous) =>
      previous.some((item) => item.id === segment.id)
        ? previous
        : [...previous, segment],
    )
  }

  const handleRemoveReview = (id) => {
    setSavedForReview((previous) => previous.filter((item) => item.id !== id))
  }

  // --- Feature 2 handlers ---
  const handleBoardFile = async (event) => {
    const file = event.target.files && event.target.files[0]
    // Reset so choosing the same file twice still fires onChange.
    event.target.value = ''
    if (!file) return

    if (snapshots.length >= BOARD_MAX_SNAPSHOTS) {
      setBoardStatus(
        `Storage limit reached (${BOARD_MAX_SNAPSHOTS} photos). Delete a snapshot to add more.`,
      )
      return
    }

    if (!file.type.startsWith('image/')) {
      setBoardStatus('Please choose an image file.')
      return
    }

    setBoardStatus('Preparing photo…')
    try {
      const image = await prepareBoardImage(file)
      const now = Date.now()
      const elapsed =
        isListening && sessionStartRef.current
          ? Math.max(0, now - sessionStartRef.current)
          : segments.length > 0
            ? segments[segments.length - 1].time
            : 0

      const record = {
        id: `board-${now}-${Math.random().toString(36).slice(2, 8)}`,
        image,
        captionText: finalTranscript.trim() || buildPlainText(segments),
        createdAt: now,
        sessionElapsed: elapsed,
      }

      setSnapshots((previous) => [...previous, record].sort((a, b) => a.createdAt - b.createdAt))

      if (boardStorageMode === 'indexeddb') {
        try {
          await boardPut(record)
        } catch {
          setBoardStorageMode('memory')
          setBoardStatus('Saved for this session only (browser storage is unavailable).')
          return
        }
      }
      setBoardStatus('Snapshot saved in this browser.')
    } catch {
      setBoardStatus('Could not add that photo. Please try another image.')
    }
  }

  const handleDeleteSnapshot = async (id) => {
    setSnapshots((previous) => previous.filter((item) => item.id !== id))
    if (boardStorageMode === 'indexeddb') {
      try {
        await boardDelete(id)
      } catch {
        // Even if the delete failed we already removed it from the view.
      }
    }
  }

  const hasCaptions = finalTranscript.trim() !== '' || interimTranscript.trim() !== ''
  const hasSegments = segments.length > 0

  // Anchor for the rescue window. While listening, "now" is measured on the
  // same clock as the caption timestamps; when stopped, we anchor to the last
  // caption so its recent history stays visible instead of ageing out.
  const rescueAnchor =
    isListening && sessionStartRef.current
      ? Math.max(0, rescueClock - sessionStartRef.current)
      : segments.length > 0
        ? segments[segments.length - 1].time
        : 0
  // The last 30 seconds of recognized captions, newest last.
  const recentSegments = segments.filter(
    (segment) => segment.time >= rescueAnchor - RESCUE_WINDOW_MS,
  )

  // Meaning Gap Detector: flagged captions (English only, see note in the panel).
  const gapHeuristicsEnabled = supportsGapHeuristics(language)
  const flaggedSegments = useMemo(() => {
    if (!gapHeuristicsEnabled) return []
    const flagged = []
    for (const segment of segments) {
      const gap = detectGap(segment.text)
      if (gap) flagged.push({ segment, gap })
    }
    return flagged
  }, [segments, gapHeuristicsEnabled])

  // Fast lookup so the Transcript tab can highlight the same segments.
  const flaggedById = useMemo(() => {
    const map = new Map()
    for (const entry of flaggedSegments) map.set(entry.segment.id, entry.gap)
    return map
  }, [flaggedSegments])

  // Only surface a warning bar for the newest caption, and only for the
  // strongest signal, so the main caption screen stays calm.
  const lastFlagged = flaggedSegments[flaggedSegments.length - 1] || null
  const latestGap =
    lastFlagged &&
    segments.length > 0 &&
    lastFlagged.segment.id === segments[segments.length - 1].id &&
    lastFlagged.gap.strong
      ? lastFlagged.gap
      : null

  const panelCounts = {
    transcript: segments.length,
    gaps: flaggedSegments.length,
    board: snapshots.length,
  }

  return (
    <div className={`app${highContrast ? ' high-contrast' : ''}`}>
      <header className="header">
        <h1 className="title">
          <span className="title-mark" aria-hidden="true" />
          LiveCaption
        </h1>
        <p className="subtitle">
          Turns spoken words into real-time text so everyone can follow along.
        </p>
      </header>

      <main className="main">
        {/* Controls */}
        <section className="controls" aria-label="Caption settings">
          <div className="field">
            <label htmlFor="language">Language</label>
            <select
              id="language"
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
              disabled={isListening}
            >
              {LANGUAGES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {isListening && (
              <span className="hint">Stop listening to change the language.</span>
            )}
          </div>

          <div className="field">
            <label htmlFor="text-size">
              Caption text size: <strong>{fontSize}px</strong>
            </label>
            <input
              id="text-size"
              type="range"
              min="20"
              max="64"
              step="2"
              value={fontSize}
              onChange={(event) => setFontSize(Number(event.target.value))}
              aria-valuemin="20"
              aria-valuemax="64"
              aria-valuenow={fontSize}
            />
          </div>

          <div className="field field-toggle">
            <label htmlFor="contrast" className="toggle">
              <input
                id="contrast"
                type="checkbox"
                checked={highContrast}
                onChange={(event) => setHighContrast(event.target.checked)}
              />
              <span>High-contrast mode</span>
            </label>
          </div>
        </section>

        {/* Buttons */}
        <section className="actions" aria-label="Caption controls">
          <button
            type="button"
            className="btn btn-start"
            onClick={handleStart}
            disabled={!isSupported || isListening}
          >
            Start Listening
          </button>
          <button
            type="button"
            className="btn btn-stop"
            onClick={handleStop}
            disabled={!isSupported || !isListening}
          >
            Stop Listening
          </button>
          <button
            type="button"
            className="btn btn-clear"
            onClick={handleClear}
            disabled={!hasCaptions && !hasSegments}
          >
            Clear
          </button>
          <button
            type="button"
            className="btn btn-rescue"
            onClick={handleOpenRescue}
            disabled={!isSupported || rescueOpen}
            aria-expanded={rescueOpen}
            aria-controls="rescue-panel"
          >
            Rescue Conversation
          </button>
        </section>

        {/* Status line, announced to screen readers */}
        <p className="status" role="status" aria-live="polite">
          {!isSupported
            ? 'Speech recognition is not supported in this browser. Please use Google Chrome or Microsoft Edge on desktop or Android.'
            : isListening
              ? 'Listening… speak and your words will appear below.'
              : 'Not listening. Press "Start Listening" to begin.'}
        </p>

        {errorMessage && (
          <p className="error" role="alert">
            {errorMessage}
          </p>
        )}

        {/* Captions display area — swapped for the rescue panel when active.
            The recognizer keeps running behind the rescue panel, so no words
            are lost while it is open. */}
        {rescueOpen ? (
          <section
            id="rescue-panel"
            ref={rescuePanelRef}
            className="rescue"
            role="region"
            aria-label="Conversation rescue"
            tabIndex={-1}
          >
            <div className="rescue-head">
              <h2 className="rescue-title">Conversation Rescue</h2>
              <p className="rescue-note">
                {isListening
                  ? 'Live captions are paused. Speech recognition is still listening.'
                  : 'Speech recognition is stopped. Recent captions are shown below.'}
              </p>
            </div>

            {rescueMessage && (
              <p className="rescue-message" role="status" aria-live="assertive">
                {rescueMessage}
              </p>
            )}

            <div className="rescue-grid" role="group" aria-label="Quick phrases">
              {RESCUE_PHRASES.map((phrase) => (
                <button
                  key={phrase}
                  type="button"
                  className="rescue-card"
                  onClick={() => handlePhrase(phrase)}
                >
                  {phrase}
                </button>
              ))}
            </div>

            <form className="rescue-form" onSubmit={handleShowReply}>
              <label className="rescue-label" htmlFor="rescue-reply">
                Type a reply to show on screen
              </label>
              <div className="rescue-form-row">
                <input
                  id="rescue-reply"
                  className="rescue-input"
                  type="text"
                  value={rescueDraft}
                  onChange={(event) => setRescueDraft(event.target.value)}
                  placeholder="Type here…"
                  autoComplete="off"
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-small"
                  disabled={!rescueDraft.trim()}
                >
                  Show on screen
                </button>
              </div>
            </form>

            <div className="rescue-history-wrap">
              <h3 className="rescue-history-title">Last 30 seconds</h3>
              {recentSegments.length === 0 ? (
                <p className="rescue-empty">
                  No captions in the last 30 seconds yet.
                </p>
              ) : (
                <ul className="rescue-history" role="log" aria-live="polite">
                  {recentSegments.map((segment) => (
                    <li className="rescue-history-item" key={segment.id}>
                      <span className="rescue-history-time">
                        {formatClock(segment.time)}
                      </span>
                      <span className="rescue-history-text">{segment.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {savedForReview.length > 0 && (
              <div className="rescue-history-wrap">
                <h3 className="rescue-history-title">Saved for review</h3>
                <ul className="rescue-history">
                  {savedForReview.map((segment) => (
                    <li className="rescue-history-item" key={segment.id}>
                      <span className="rescue-history-time">
                        {formatClock(segment.time)}
                      </span>
                      <span className="rescue-history-text">{segment.text}</span>
                      <button
                        type="button"
                        className="btn btn-small btn-secondary"
                        onClick={() => handleRemoveReview(segment.id)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <button
              type="button"
              className="btn btn-start rescue-return"
              onClick={handleCloseRescue}
            >
              Return to live captions
            </button>
          </section>
        ) : (
          <section
            ref={captionsRef}
            className="captions"
            style={{ '--caption-size': `${fontSize}px` }}
            role="log"
            aria-live="polite"
            aria-label="Live captions"
          >
            {!hasCaptions ? (
              <p className="captions-placeholder">
                Your live captions will appear here.
              </p>
            ) : (
              <p className="captions-text">
                {finalTranscript}
                <span className="interim">{interimTranscript}</span>
              </p>
            )}
          </section>
        )}

        {/* Compact gap warning for the newest caption only. All flagged
            captions are listed in the Gap detector tab. */}
        {!rescueOpen && latestGap && (
          <p className="gap-notice" role="note">
            <span className="gap-notice-text">
              {latestGap.messages.join(' ')}
            </span>
            <button
              type="button"
              className="btn btn-small btn-secondary"
              onClick={() => setActivePanel('gaps')}
            >
              Review flagged captions
            </button>
          </p>
        )}

        {/* Insights workspace: Transcript / Gap detector / Board sync, kept in
            tabs so the caption screen stays uncluttered. */}
        <section className="workspace" aria-label="Conversation insights">
          <div className="tabs" role="tablist" aria-label="Insight panels">
            {PANELS.map((panel) => {
              const count = panelCounts[panel.id]
              return (
                <button
                  key={panel.id}
                  id={`tab-${panel.id}`}
                  type="button"
                  role="tab"
                  aria-selected={activePanel === panel.id}
                  aria-controls={`panel-${panel.id}`}
                  tabIndex={activePanel === panel.id ? 0 : -1}
                  className={`tab${activePanel === panel.id ? ' tab-active' : ''}`}
                  onClick={() => setActivePanel(panel.id)}
                  onKeyDown={handleTabKeyDown}
                >
                  <span>{panel.label}</span>
                  {count > 0 && (
                    <>
                      <span className="tab-badge" aria-hidden="true">
                        {count}
                      </span>
                      <span className="sr-only">{count} items</span>
                    </>
                  )}
                </button>
              )
            })}
          </div>

          {activePanel === 'transcript' && (
            <div
              id="panel-transcript"
              role="tabpanel"
              aria-labelledby="tab-transcript"
              tabIndex={0}
              className="panel"
            >
              <div className="transcript-head">
                <h2 className="transcript-title">Transcript</h2>
                <div className="transcript-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={() => handleDownload('txt')}
                    disabled={!hasSegments}
                  >
                    Download .txt
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={() => handleDownload('srt')}
                    disabled={!hasSegments}
                  >
                    Download .srt
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={() => handleDownload('vtt')}
                    disabled={!hasSegments}
                  >
                    Download .vtt
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={handleCopy}
                    disabled={!hasSegments}
                  >
                    Copy
                  </button>
                </div>
              </div>

              {copyStatus && (
                <p className="transcript-status" role="status" aria-live="polite">
                  {copyStatus}
                </p>
              )}

              {!hasSegments ? (
                <p className="transcript-empty">
                  Your captions are saved automatically and stay here even if you
                  refresh the page. Download or copy them with the buttons above.
                </p>
              ) : (
                <ul className="transcript-list">
                  {segments.map((segment) => {
                    const gap = flaggedById.get(segment.id)
                    return (
                      <li
                        className={`transcript-item${gap ? ' transcript-item-warn' : ''}`}
                        key={segment.id}
                      >
                        <span className="transcript-time">
                          {formatClock(segment.time)}
                        </span>
                        <span className="transcript-text">{segment.text}</span>
                        {gap && (
                          <span className="transcript-warn" role="note">
                            {gap.messages.join(' ')}
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}

          {activePanel === 'gaps' && (
            <div
              id="panel-gaps"
              role="tabpanel"
              aria-labelledby="tab-gaps"
              tabIndex={0}
              className="panel"
            >
              <h2 className="panel-title">Meaning Gap Detector</h2>
              <p className="panel-note">
                Uses simple on-device language rules to flag captions that may be
                incomplete or unclear. It never changes your captions and cannot be
                certain — speech recognition here does not report word confidence,
                so treat each flag as a hint to double-check.
              </p>
              {!gapHeuristicsEnabled && (
                <p className="panel-note">
                  Gap detection is currently tuned for English captions only, so
                  nothing is flagged for {language}.
                </p>
              )}

              {savedForReview.length > 0 && (
                <p className="panel-note">
                  {savedForReview.length} saved item
                  {savedForReview.length === 1 ? '' : 's'} will appear in
                  Conversation Rescue for later review.
                </p>
              )}

              {flaggedSegments.length === 0 ? (
                <p className="panel-empty">No unclear captions detected so far.</p>
              ) : (
                <ul className="gap-list">
                  {flaggedSegments.map(({ segment, gap }) => {
                    const saved = savedForReview.some(
                      (item) => item.id === segment.id,
                    )
                    return (
                      <li className="gap-item" key={segment.id}>
                        <div className="gap-item-head">
                          <span className="gap-time">
                            {formatClock(segment.time)}
                          </span>
                          <span className="gap-tag">Flagged</span>
                        </div>
                        <p className="gap-text">{segment.text}</p>
                        <p className="gap-warning" role="note">
                          {gap.messages.join(' ')}
                        </p>
                        <div className="gap-actions">
                          <button
                            type="button"
                            className="btn btn-small btn-primary"
                            onClick={handleRequestRepeat}
                          >
                            Request repetition
                          </button>
                          <button
                            type="button"
                            className="btn btn-small btn-secondary"
                            onClick={() => handleSaveForReview(segment)}
                            disabled={saved}
                          >
                            {saved ? 'Saved for review' : 'Save for review'}
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          )}

          {activePanel === 'board' && (
            <div
              id="panel-board"
              role="tabpanel"
              aria-labelledby="tab-board"
              tabIndex={0}
              className="panel"
            >
              <h2 className="panel-title">Caption + Board Sync</h2>
              <p className="panel-note">
                Photograph a whiteboard, blackboard or slide and keep the captions
                that were showing at that moment. Photos are stored only in this
                browser and are never uploaded.
              </p>

              <div className="board-add">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => boardInputRef.current?.click()}
                  disabled={snapshots.length >= BOARD_MAX_SNAPSHOTS}
                >
                  Add board / slide photo
                </button>
                <input
                  ref={boardInputRef}
                  className="sr-only"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleBoardFile}
                  aria-label="Choose a whiteboard or slide photo"
                />
                <span className="board-hint">
                  On phones this opens the camera; on a computer you can pick an
                  image file.
                </span>
              </div>

              {boardStorageMode === 'memory' && (
                <p className="panel-note" role="status">
                  This browser is not allowing saved photos, so snapshots will last
                  only until you close the page.
                </p>
              )}
              {boardStatus && (
                <p className="panel-note" role="status" aria-live="polite">
                  {boardStatus}
                </p>
              )}

              {snapshots.length === 0 ? (
                <p className="panel-empty">No board or slide photos yet.</p>
              ) : (
                <ol className="board-timeline">
                  {snapshots.map((snapshot) => (
                    <li className="board-item" key={snapshot.id}>
                      <img
                        className="board-image"
                        src={snapshot.image}
                        alt={`Board or slide captured at ${formatWallClock(snapshot.createdAt)}`}
                      />
                      <div className="board-info">
                        <div className="board-meta">
                          <span className="board-time">
                            {formatWallClock(snapshot.createdAt)}
                          </span>
                          {typeof snapshot.sessionElapsed === 'number' && (
                            <span className="board-time">
                              at {formatClock(snapshot.sessionElapsed)} in session
                            </span>
                          )}
                        </div>
                        <p className="board-caption">
                          {snapshot.captionText ||
                            'No captions were captured with this photo.'}
                        </p>
                        <button
                          type="button"
                          className="btn btn-small btn-secondary"
                          onClick={() => handleDeleteSnapshot(snapshot.id)}
                        >
                          Delete snapshot
                        </button>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </section>
      </main>

      <footer className="footer">
        <p>Built for deaf and hard-of-hearing people. Works best in Chrome or Edge.</p>
      </footer>
    </div>
  )
}

export default App
