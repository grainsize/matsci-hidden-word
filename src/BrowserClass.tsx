import { useEffect, useRef, useState, type FormEvent } from 'react'
import { onAuthStateChanged, signInAnonymously } from 'firebase/auth'
import { collection, doc, getDocs, getDocsFromServer, getDoc, getDocFromServer, onSnapshot, serverTimestamp, setDoc, runTransaction } from 'firebase/firestore'
import QRCode from 'qrcode'
import practiceExamples from '../functions/practice-examples.json'
import { Dictionary } from './Dictionary'
import { auth, db } from './firebase'
import { answerPool, browserBotHint, browserRelatedClues, browserSimilarity, evaluateBrowserHint, isBrowserWord, wordInputMessage } from './browserVocabulary'

const threshold = 65
const invalidHintMessage = '정답과 같은 단어나 이미 사용한 힌트는 제출할 수 없습니다.'
const phaseMs = 120000
type Player = { id: string; name: string }
type Score = Player & { points: number; virtual?: boolean }
type Hint = { word: string; score: number }
type Result = { name: string; word: string; correct: boolean }
type Room = {
  owner: string
  phase: 'lobby' | 'choose' | 'hint' | 'guess' | 'review' | 'closed' | 'finished'
  author?: string
  round: number
  attempt: number
  deadline: number
  hints: Hint[]
  automaticHint: string
  answer: string
  scores: Score[]
  results: Result[]
  published: boolean
}
const virtualNames = [
  '뉴턴', '아인슈타인', '에디슨', '맥스웰', '가우스', '푸아송',
  '패러데이', '퀴리', '테슬라', '갈릴레이', '케플러', '파스칼'
]
const virtualName = (index: number) => {
  const name = virtualNames[index % virtualNames.length]
  const group = Math.floor(index / virtualNames.length) + 1
  return group === 1 ? name : `${name} ${group}`
}
const makeVirtualPlayers = (count: number, offset: number): Score[] => Array.from({length: count}, (_, index) => ({
  id: `virtual-${offset + index + 1}`, name: virtualName(offset + index), points: 0, virtual: true
}))

function virtualAnswers(room: Room, answer: string) {
  const options = answerPool.filter(word =>
    browserSimilarity(answer, word) < 100 &&
    !room.hints.some(hint => browserSimilarity(hint.word, word) === 100) &&
    (!room.automaticHint || browserSimilarity(room.automaticHint, word) !== 100))
    .map(word => ({word, relevance: Math.max(0, ...room.hints.map(hint => browserSimilarity(hint.word, word)))}))
    .sort((a, b) => b.relevance - a.relevance)
  const bots = room.scores.filter(score => score.virtual && score.id !== room.author)
  return bots.map((score, index) => ({
    id: score.id,
    word: room.attempt === 3 && index === (room.round - 1) % bots.length
      ? answer : options[(index + (room.attempt - 1) * bots.length) % options.length]?.word ?? '우산'
  }))
}

const resetRound = {attempt: 1, deadline: 0, hints: [], automaticHint: '', answer: '', results: [], published: false}
const roomPath = (id: string) => doc(db, 'browserRooms', id)
const secretPath = (id: string, room: Pick<Room, 'author' | 'round'>) =>
  doc(db, 'browserRooms', id, 'private', room.author ? `answer-${room.round}` : 'answer')
const rosterPath = (id: string) => collection(db, 'browserRooms', id, 'players')
const answersPath = (id: string, attempt: string) => collection(db, 'browserRooms', id, 'attempts', attempt, 'answers')
const attemptId = (room: Room) => `${room.round}-${room.attempt}`
const href = (id: string, mode = 'join') => {
  const url = new URL(location.pathname, location.origin)
  url.searchParams.set('room', id)
  if (mode !== 'join') url.searchParams.set('mode', mode)
  return url.href
}
const errorText = (err: unknown) => err instanceof Error ? err.message : '다시 시도해 주세요.'

function chooseCandidates() {
  const pool = [...answerPool]
  return Array.from({length: 4}, () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0])
}

function BrowserGameGuide() {
  return <section className="panel stack" aria-label="게임 안내">
    <details className="guide">
      <summary>게임 방법</summary>
      <ol className="guide-steps">
        <li>진행자 화면의 QR을 스캔하고 이름을 입력해 입장하세요.</li>
        <li>차례가 된 참가자는 자기 기기에서 출제 보기 네 개 중 하나를 고르고 힌트를 제출합니다. <strong>정답과 힌트의 유사도가 {threshold}% 이상이면 바로 추리를 시작합니다.</strong> 기준에 미달하면 다른 힌트를 제출하세요. 10개를 제출할 때까지 기준을 충족하지 못하면 자동으로 관련 단어 하나가 공개되고 추리가 시작됩니다. 제한 시간이 끝나도 추리를 시작할 수 있습니다.</li>
        <li>참가자는 공개 힌트와 재료용어사전을 보고 답안을 냅니다.</li>
        <li>추리는 최대 세 차례입니다. 1차, 2차, 3차에서 맞히면 각각 3점, 2점, 1점을 받습니다.</li>
      </ol>
    </details>
    <details className="guide">
      <summary>유사도 계산 기준</summary>
      <ol className="guide-steps">
        <li><strong>같은 개념은 100%</strong><span>띄어쓰기와 대소문자를 정리하고, 등록된 한글명·영어명·약어·음역을 같은 개념으로 처리합니다. 예를 들어 적층결함, stacking fault, 스태킹폴트는 100%입니다.</span></li>
        <li><strong>등록된 재료과학 관계</strong><span>상위 범주 한 단계는 79%, 두 단계는 68%, 세 단계는 60%입니다. 등록된 직접 관련어는 86%, 별도로 연결한 공정·조직·물성 관계는 78%입니다. 검토한 개별 단어쌍에는 별도 점수를 적용합니다. 예를 들어 시효와 석출은 86%입니다.</span></li>
        <li><strong>간접 관련성과 0%</strong><span>같은 개념군은 최소 58%, 공통 관련어를 가진 쌍은 최소 48%입니다. 사전 용어는 다국어 AI 모델로 용어명과 정의를 비교합니다. 모델 점수만으로는 최대 64%이며, 검토한 재료과학 관계는 65% 기준을 넘을 수 있습니다. 일부 구조·공정·물성 용어는 힌트로 통과할 수 있어도 답안으로는 별도 판정합니다. 사전에 없는 단어도 브라우저에서 모델로 비교합니다. 처음에는 모델을 불러오는 데 시간이 걸릴 수 있습니다. 기본 유사도는 입력 순서를 바꿔도 같습니다. 관련어 맵은 기준 단어에 맞춰 힌트를 보여줍니다.</span></li>
        <li><strong>게임 적용</strong><span>힌트가 {threshold}% 이상이면 추리가 바로 열립니다. 10개까지 기준에 못 미치면 자동 힌트가 나옵니다. 답안은 동일 개념으로 판정되는 100%일 때만 인정되며, 정답과 같은 단어는 힌트로, 공개 힌트와 같은 단어는 답안으로 제출할 수 없습니다.</span></li>
      </ol>
    </details>
  </section>
}

function RelatedClues({answer, onSelect, used = [], initiallyOpen = false}: {
  answer: string; onSelect: (word: string) => void; used?: Hint[]; initiallyOpen?: boolean
}) {
  const clues = browserRelatedClues(answer).filter(clue =>
    !used.some(hint => browserSimilarity(hint.word, clue.word) === 100))
  if (!clues.length) return null
  return <details className="guide" key={answer} open={initiallyOpen || undefined}>
    <summary>관련어 맵 · {clues.length}개</summary>
    <div className="row" role="group" aria-label="관련어 맵">
      {clues.map(({word, score}) => <button key={word} type="button" onClick={() => onSelect(word)}>
        {word} · {score}%
      </button>)}
    </div>
  </details>
}

function BrowserPractice({onBack}: {onBack: () => void}) {
  const [base, setBase] = useState(practiceExamples[0])
  const [input, setInput] = useState('')
  const [result, setResult] = useState('')
  const comparison = useRef(0)
  async function compare(word: string) {
    const input = word.trim()
    if (!input) return
    const request = ++comparison.current
    setResult('유사도 계산 중…')
    try {
      const score = await evaluateBrowserHint(base, input)
      if (request === comparison.current) setResult(`${base} · ${input} · 힌트 점수 ${score.toFixed(1)}%`)
    } catch (error) {
      if (request === comparison.current) setResult(errorText(error))
    }
  }
  return <section className="panel stack">
    <h2>개인 연습</h2>
    <p>기준 단어를 고르고 관련어 맵의 단어를 누르거나, 비교할 단어 하나를 입력하세요.</p>
    <button type="button" onClick={onBack}>대기실로 돌아가기</button>
    <div className="choices" role="group" aria-label="기준 단어">
      {practiceExamples.map(example => <button type="button" key={example} aria-pressed={base === example}
        className={base === example ? 'primary' : undefined}
        onClick={() => { comparison.current++; setBase(example); setInput(''); setResult('') }}>{example}</button>)}
    </div>
    <RelatedClues answer={base} initiallyOpen onSelect={word => { setInput(word); compare(word) }}/>
    <form className="row" onSubmit={event => { event.preventDefault(); compare(input) }}>
      <label>비교 단어<input required maxLength={80} value={input}
        onChange={event => { comparison.current++; setInput(event.target.value); setResult('') }}/></label>
      <button disabled={!input.trim()}>유사도 확인</button>
    </form>
    {result && <p role="status">{result}</p>}
  </section>
}

export function BrowserClass() {
  const query = new URLSearchParams(location.search)
  const id = query.get('room')?.match(/^[a-zA-Z0-9_-]{16,64}$/)?.[0] ?? ''
  const mode = query.get('mode')
  const [uid, setUid] = useState('')
  const [room, setRoom] = useState<Room>()
  const [player, setPlayer] = useState<Player>()
  const [roster, setRoster] = useState<Player[]>([])
  const [submitted, setSubmitted] = useState(false)
  const [received, setReceived] = useState(0)
  const [name, setName] = useState('')
  const [virtualInput, setVirtualInput] = useState('')
  const [word, setWord] = useState('')
  const [practiceOpen, setPracticeOpen] = useState(false)
  const [candidates, setCandidates] = useState(chooseCandidates)
  const [qr, setQr] = useState('')
  const [secret, setSecret] = useState('')
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const host = mode === 'host' && !!uid && room?.owner === uid
  const watch = mode === 'watch'
  const author = room?.scores.find(score => score.id === room.author)
  const isAuthor = !watch && !host && !!uid && author?.id === uid
  const currentAttempt = room && attemptId(room)
  const realPlayers = room?.scores.filter(score => !score.virtual && score.id !== room?.author) ?? []
  const participantIds = realPlayers.map(score => score.id).join(',')
  const virtualCount = room?.scores.filter(score => score.virtual).length ?? 0

  useEffect(() => onAuthStateChanged(auth, user => setUid(user?.uid ?? '')), [])
  useEffect(() => {
    if (!id) return
    return onSnapshot(roomPath(id), snap => {
      setRoom(snap.data() as Room | undefined)
      if (!snap.exists()) setError('수업이 열리지 않았습니다. 학생 입장 링크를 확인하세요.')
    }, err => setError(errorText(err)))
  }, [id])
  useEffect(() => {
    if (!id || !uid || watch) return
    return onSnapshot(doc(rosterPath(id), uid), {includeMetadataChanges: true}, snap => {
      if (!snap.metadata.hasPendingWrites) setPlayer(snap.exists() ? {id: uid, name: snap.data().name} : undefined)
    },
      err => setError(errorText(err)))
  }, [id, uid, watch])
  useEffect(() => {
    if (!host) return
    const stopRoster = onSnapshot(rosterPath(id), snap => setRoster(snap.docs.map(entry => ({id: entry.id, name: entry.data().name}))),
      err => setError(errorText(err)))
    return stopRoster
  }, [host, id])
  useEffect(() => {
    setSecret('')
    if (!(isAuthor || host && !author) || room?.phase !== 'hint') return
    let active = true
    void getDocFromServer(secretPath(id, room)).then(snap => {
      if (active) setSecret(snap.data()?.word ?? '')
    }).catch(err => {
      if (active) setError(errorText(err))
    })
    return () => { active = false }
  }, [id, isAuthor, host, author?.id, room?.phase, room?.round])
  useEffect(() => {
    if (room?.phase === 'choose') {
      setWord('')
      setCandidates(chooseCandidates())
    }
  }, [room?.round, room?.phase])
  useEffect(() => {
    if (id && (host || watch)) void QRCode.toDataURL(href(id), {width: 420, margin: 4}).then(setQr).catch(err => setError(errorText(err)))
  }, [host, watch, id])
  useEffect(() => {
    setSubmitted(false)
    setReceived(0)
    if (!currentAttempt || !uid || watch || isAuthor) return
    const ref = answersPath(id, currentAttempt)
    if (host) {
      const eligible = new Set(participantIds.split(','))
      return onSnapshot(ref, snap => setReceived(snap.docs.filter(entry => eligible.has(entry.id)).length), err => setError(errorText(err)))
    }
    return onSnapshot(doc(ref, uid), snap => setSubmitted(snap.exists()), err => setError(errorText(err)))
  }, [currentAttempt, host, id, isAuthor, participantIds, uid, watch])
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])

  async function act(operation: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await operation() } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }
  async function identity() {
    return auth.currentUser?.uid ?? (await signInAnonymously(auth)).user.uid
  }
  async function create() {
    const owner = await identity()
    const ref = doc(collection(db, 'browserRooms'))
    await setDoc(ref, {owner, phase: 'lobby', round: 0, scores: [], ...resetRound})
    localStorage.setItem('matsci-browser-room', ref.id)
    location.assign(href(ref.id, 'host'))
  }
  async function join() {
    const value = name.trim()
    if (!value) return
    const key = await identity()
    await setDoc(doc(rosterPath(id), key), {name: value})
  }
  async function update(patch: Partial<Room> | ((current: Room) => Partial<Room>), privatePatch?: {word: string; results: Result[]}) {
    await runTransaction(db, async tx => {
      const ref = roomPath(id)
      const current = (await tx.get(ref)).data() as Room | undefined
      if (!room || current?.phase !== room.phase || current.round !== room.round || current.attempt !== room.attempt)
        throw Error('게임 단계가 바뀌었습니다. 화면을 확인하세요.')
      const changes = typeof patch === 'function' ? patch(current) : patch
      tx.update(ref, changes)
      if (privatePatch) tx.set(secretPath(id, {...current, ...changes}), privatePatch)
    })
  }
  async function addVirtualPlayers() {
    const count = Number(virtualInput)
    await update(current => {
      if (!Number.isInteger(count) || count < 1 || count + roster.length + current.scores.length > 100)
        throw Error('추가할 수 있는 인원 범위 안에서 정수를 입력해 주세요.')
      return {scores: [...current.scores, ...makeVirtualPlayers(count, current.scores.length)]}
    })
    setVirtualInput('')
  }
  async function startRound() {
    if (!room) return
    const players: Score[] = room.phase === 'lobby' ? (await getDocsFromServer(rosterPath(id))).docs.map(entry => ({
      id: entry.id, name: entry.data().name as string, points: 0
    })).sort((a, b) => a.name.localeCompare(b.name, 'ko')) : room.scores
    const scores = room.phase === 'lobby' ? [...players, ...room.scores.filter(player => player.virtual)] : players
    if (scores.length < 2 || scores.length > 100) throw Error('참가자가 2명 이상 100명 이하일 때 시작할 수 있습니다.')
    const next = scores[room.round]
    if (!next) return
    const round = {...resetRound, scores, round: room.round + 1, author: next.id}
    if (next.virtual) {
      const [answer] = chooseCandidates()
      const clues = browserBotHint(answer)
      await update({...round, phase: 'guess', deadline: Date.now() + phaseMs,
        hints: clues ? [clues] : []}, {word: answer, results: []})
    } else {
      await update({...round, phase: 'choose'})
    }
  }
  async function selectAnswer() {
    if (!isAuthor || room?.phase !== 'choose' || !candidates.includes(word)) return
    await update({phase: 'hint', deadline: Date.now() + phaseMs}, {word, results: []})
    setWord('')
  }
  async function openGuess(hints = room?.hints ?? [], automaticHint = '') {
    await update({hints, automaticHint, phase: 'guess', deadline: Date.now() + phaseMs})
  }
  async function hint() {
    if (!room || !secret || now >= room.deadline) return
    const guess = word.trim()
    if (browserSimilarity(secret, guess) === 100 || room.hints.some(entry => browserSimilarity(entry.word, guess) === 100))
      throw Error(invalidHintMessage)
    const score = await evaluateBrowserHint(secret, guess)
    if (Date.now() >= room.deadline) throw Error('힌트 제출 시간이 끝났습니다.')
    const hints = [...room.hints, {word: guess, score}]
    if (score >= threshold || hints.length === 10) await openGuess(hints, score < threshold ? browserBotHint(secret, hints.map(hint => hint.word))?.word ?? '' : '')
    else await update({hints})
    setWord('')
  }
  async function guess() {
    if (!room || !uid || isAuthor || !currentAttempt || submitted) return
    const value = word.trim()
    if (!isBrowserWord(value)) throw Error(wordInputMessage)
    if (room.hints.some(entry => browserSimilarity(entry.word, value) === 100) ||
      (room.automaticHint && browserSimilarity(room.automaticHint, value) === 100)) throw Error('공개된 힌트와 같은 단어입니다.')
    await setDoc(doc(answersPath(id, currentAttempt), uid), {word: value, submittedAt: serverTimestamp()})
    setWord('')
  }
  async function closeAttempt() {
    if (!room || !currentAttempt) return
    const people = new Map(room.scores.map(score => [score.id, score.name]))
    const docs = (await getDocs(answersPath(id, currentAttempt))).docs.filter(entry => realPlayers.some(player => player.id === entry.id))
    if (docs.length < realPlayers.length && Date.now() < room.deadline) throw Error('전체 답안 제출 또는 제한 시간 종료를 기다려 주세요.')
    const answer = (await getDoc(secretPath(id, room))).data()?.word
    if (!answer) throw Error('출제 정답을 불러오지 못했습니다.')
    const correctIds = new Set<string>()
    const submittedWords = docs.map(entry => ({id: entry.id, word: entry.data().word as string}))
    const results = [...submittedWords, ...virtualAnswers(room, answer)].map(entry => {
      const correct = browserSimilarity(answer, entry.word) === 100
      if (correct) correctIds.add(entry.id)
      return {name: people.get(entry.id)!, word: entry.word, correct}
    })
    const solved = correctIds.size > 0
    await update({
      phase: solved || room.attempt === 3 ? 'closed' : 'review', deadline: 0, results: [], published: false,
      answer: solved ? answer : '', scores: room.scores.map(score => ({
        ...score, points: score.points + (correctIds.has(score.id) ? 4 - room.attempt : 0)
      }))
    }, {word: answer, results})
  }
  async function publishAnswers() {
    if (!room) return
    const results = (await getDoc(secretPath(id, room))).data()?.results as Result[] | undefined
    await update({published: true, results: results ?? []})
  }
  const submit = (operation: () => Promise<void>) => (event: FormEvent) => { event.preventDefault(); void act(operation) }
  const seconds = Math.max(0, Math.ceil(((room?.deadline ?? 0) - now) / 1000))
  const canGuess = !isAuthor && room?.phase === 'guess' && room.scores.some(score => score.id === uid) && !submitted && seconds > 0
  const previousRoom = localStorage.getItem('matsci-browser-room')
  if (!id) return <main className="app stack entrance"><h1>MATSCI HIDDEN WORD</h1>
    <section className="panel stack"><h2>수업 게임</h2>
      <button className="primary" disabled={busy} onClick={() => void act(create)}>게임 열기</button>
      {previousRoom && <a href={href(previousRoom, 'host')}>이전 게임 이어 열기</a>}
      <p>학생은 진행자가 보여주는 QR을 스캔해 입장하세요.</p>
      {error && <p role="alert" className="notice">{error}</p>}
    </section></main>

  if (!room) return <main className="app stack"><p role="status">{error || '수업에 연결하는 중입니다.'}</p></main>


  const inPractice = !host && !watch && !!player && room.phase === 'lobby' && practiceOpen
  if (inPractice) return <main className="app stack">
    <h1>MATSCI HIDDEN WORD</h1>
    <p role="status">본게임이 시작되면 자동으로 이동합니다.</p>
    <BrowserPractice onBack={() => setPracticeOpen(false)}/>
    <BrowserGameGuide/>
    <Dictionary tutorial/>
  </main>

  return <main className={watch ? 'app projector stack' : 'app stack'}>
    <h1>MATSCI HIDDEN WORD</h1>
    {mode === 'host' && uid && !host && <p role="alert">이 수업을 연 브라우저에서 진행할 수 있습니다.</p>}
    {(host || watch) && room.phase === 'lobby' && <section className="panel stack">
      <h2>학생 입장{host && ` · ${roster.length}명`}</h2>
      {qr && <img src={qr} width={320} height={320} alt="학생 입장 QR"/>}
      <a href={href(id)}>학생 입장 주소</a>
      {host && <>
        {!!virtualCount && <p role="status">가상 플레이어 {virtualCount}명 참가 중</p>}
        {roster.length + virtualCount < 100 && <form className="row" onSubmit={submit(addVirtualPlayers)}>
          <label>추가할 가상 플레이어 수
            <input type="number" min={1} max={100 - roster.length - virtualCount} step={1} required
              value={virtualInput} onChange={event => setVirtualInput(event.target.value)}/>
          </label>
          <button disabled={busy}>가상 플레이어 추가하기</button>
        </form>}
      </>}
      <p>{roster.map(entry => entry.name).join(' · ')}</p>
    </section>}
    {!host && !watch && !player && mode !== 'host' && room.phase === 'lobby' && <section className="panel">
      <h2>학생 입장</h2>
      <form className="row" onSubmit={submit(join)}>
        <label>이름<input required value={name} maxLength={40} onChange={event => setName(event.target.value)}/></label>
        <button className="primary" disabled={busy}>입장</button>
      </form>
    </section>}
    {player && !host && room.phase === 'lobby' && <section className="panel stack">
      <h2>대기실</h2>
      <p>{player.name} 님 · 게임 시작 대기 중</p>
      <button className="primary" onClick={() => setPracticeOpen(true)}>개인 연습 시작</button>
    </section>}
    {player && !host && room.phase !== 'lobby' && <p>{player.name} 님 · 본게임</p>}
    {host && room.phase === 'lobby' && <section className="panel stack">
      <h2>참가자 확정</h2>
      <p>참가자가 모두 입장하면 명단을 확정하고 첫 출제 차례를 시작하세요.</p>
      <button className="primary" disabled={busy || roster.length + virtualCount < 2}
        onClick={() => void act(startRound)}>참가자 확정 및 시작</button>
    </section>}
    {room.round > 0 && author && <section className="panel stack">
      <h2>출제 순서</h2>
      <ol>{room.scores.map(score => <li key={score.id} aria-current={score.id === author.id ? 'step' : undefined}>
        {score.name}{score.id === author.id ? ' · 현재 출제자' : ''}
      </li>)}</ol>
      <p>출제자 · <strong>{author.name}</strong></p>
      <p>추리 참가자 · {room.scores.filter(score => score.id !== author.id).map(score => score.name).join(' · ')}</p>
    </section>}
    {isAuthor && room.phase === 'choose' && <section className="panel stack">
      <h2>내 출제 단어 선택</h2>
      <div className="choices" role="group" aria-label="출제 단어 보기">
        {candidates.map(candidate => <button key={candidate} type="button" disabled={busy}
          aria-pressed={word === candidate} className={word === candidate ? 'primary' : undefined}
          onClick={() => setWord(candidate)}>{candidate}</button>)}
      </div>
      <button className="primary" disabled={busy || !word} onClick={() => void act(selectAnswer)}>출제 단어 확정</button>
    </section>}
    {host && room.phase === 'closed' && <section className="panel row">
      {room.round < room.scores.length && <button disabled={busy} onClick={() => void act(startRound)}>다음 참가자 출제 시작</button>}
      <button disabled={busy} onClick={() => void act(() => update({phase: 'finished'}))}>게임 종료</button>
    </section>}
    {room.round > 0 && <section className="panel stack">
      <h2>{room.round}번째 문제 · {room.phase === 'choose' ? '출제 단어 선택 중' : room.phase === 'hint' ? '힌트 제시' : room.phase === 'guess' ? `${room.attempt}차 추리` : room.phase === 'finished' ? '최종 결과' : '제출 마감'}</h2>
      {room.deadline > 0 && <p>{seconds}초 남음</p>}
      {room.hints.map(entry => <p key={entry.word}>{entry.word} · {entry.score}%</p>)}
      {room.automaticHint && <p>자동 힌트 · {room.automaticHint}</p>}
      {room.phase === 'hint' && room.hints.length > 0 && <p role="status">힌트가 65%에 미달했습니다. 다른 힌트를 제출해 주세요.</p>}
      {(isAuthor || host && !author) && room.phase === 'hint' && <form className="stack" onSubmit={submit(hint)}>
        {isAuthor && <p>내 출제 단어 · <strong>{secret}</strong></p>}
        <div className="row">
          <label>공개할 힌트<input disabled={busy} required maxLength={80} value={word} aria-describedby="hint-restriction"
            onChange={event => {
              setWord(event.target.value)
              if (error === invalidHintMessage) setError('')
            }}/></label>
          <button className="primary" disabled={busy || !secret || !seconds || !word.trim()}>{busy ? '유사도 계산 중…' : '힌트 제출'}</button>
        </div>
        <p id="hint-restriction" role={error === invalidHintMessage ? 'alert' : undefined}
          className={error === invalidHintMessage ? 'notice' : 'muted'}>{invalidHintMessage}</p>
        {isAuthor && secret && <RelatedClues answer={secret} used={room.hints}
          onSelect={clue => { if (!busy) { setWord(clue); if (error === invalidHintMessage) setError('') } }}/>}
      </form>}
      {host && room.phase === 'hint' && !seconds &&
        <button disabled={busy} onClick={() => void act(() => openGuess())}>추리 시작</button>}
      {canGuess && !watch && <form className="row" onSubmit={submit(guess)}>
        <label>답안<input required maxLength={80} value={word} onChange={event => setWord(event.target.value)}/></label>
        <button className="primary" disabled={busy}>답안 제출</button>
      </form>}
      {room.phase === 'guess' && submitted && !host && <p role="status">답안을 제출했습니다.</p>}
      {host && room.phase === 'guess' && <>
        <p>학생 답안 {received} / {realPlayers.length}명{virtualCount > 0 && ` · 가상 플레이어 ${virtualCount}명`}</p>
        <button className="primary" disabled={busy || seconds > 0 && received < realPlayers.length} onClick={() => void act(closeAttempt)}>이번 차수 마감</button>
      </>}
      {host && (room.phase === 'review' || room.phase === 'closed') && !room.published && <button disabled={busy}
        onClick={() => void act(publishAnswers)}>답안 보기</button>}
      {room.published && <ul>{room.results.map((result, index) => <li key={index}>{result.name} · {result.word} · {result.correct ? '정답' : '오답'}</li>)}</ul>}
      {room.answer && <p>공개 정답 · <strong>{room.answer}</strong></p>}
      {room.phase === 'review' && <>
        <p>이번 차수에서 맞힌 사람이 없습니다.</p>
        {host && <button className="primary" disabled={busy} onClick={() => void act(() => update({
          phase: 'guess', attempt: room.attempt + 1, deadline: Date.now() + phaseMs, results: [], published: false
        }))}>{room.attempt + 1}차 추리 시작</button>}
      </>}
    </section>}
    {room.scores.length > 0 && <section className="panel"><h2>점수</h2>
      <ol>{[...room.scores].sort((a, b) => b.points - a.points).map(score => <li key={score.id}>{score.name} · {score.points}점</li>)}</ol>
    </section>}
    {error && error !== invalidHintMessage && <p role="alert" className="notice">{error}</p>}
    {!watch && (room.phase === 'lobby' || !host) && <BrowserGameGuide/>}
    {!watch && !host && !!player && room.phase !== 'lobby' && room.phase !== 'finished' && <Dictionary/>}
  </main>
}
