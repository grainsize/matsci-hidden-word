import { StrictMode, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { onIdTokenChanged, signInAnonymously, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth'
import { collection, doc, onSnapshot } from 'firebase/firestore'
import QRCode from 'qrcode'
import { auth, configured, db, emulated, invoke, testTeam } from './firebase'
import type { Code, Control, Guess, Hint, History, Live, Member, Room, Round, Rules, Scores, State } from './types'
import practiceExamples from '../functions/practice-examples.json'
import { Dictionary, DictionaryRule } from './Dictionary'
import './style.css'

const stages = ['대기실', '자유 연습', '모의 게임', '출제 단어 선택', '본게임', '최종 결과']
const mainRoundCount = 3
const defaultHintThreshold = 70
const teams = Array.from({length: 10}, (_, i) => String(i + 1))
const teamLabel = (id: string) => `${id}조`
const optionalMessage = (error: unknown) => error instanceof Error ? error.message : '요청을 완료하지 못했습니다.'
const href = (mode: string, id: string) => `#/${mode}${id ? `?s=${encodeURIComponent(id)}` : ''}`
const csv = (rows: unknown[][]) => '\uFEFF' + rows.map(row => row.map(value => {
  const plain = String(value ?? '')
  const safe = /^(?:[\t\r]|\s*[=+@-])/.test(plain) && typeof value !== 'number' ? "'" + plain : plain
  return '"' + safe.replaceAll('"', '""') + '"'
}).join(',')).join('\r\n')
function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function useRoute() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const receive = () => setHash(location.hash)
    addEventListener('hashchange', receive)
    return () => removeEventListener('hashchange', receive)
  }, [])
  const [path, query] = hash.slice(2).split('?')
  const requested = new URLSearchParams(query).get('s') || ''
  return { mode: path || '', id: /^[a-zA-Z0-9_-]{1,64}$/.test(requested) ? requested : '' }
}

function useDoc<T>(path: string) {
  const [snapshot, setSnapshot] = useState<{ path: string; value: T | null; error?: string }>()
  useEffect(() => {
    if (!path || !configured) return
    return onSnapshot(doc(db, path),
      value => setSnapshot({ path, value: (value.data() as T | undefined) || null }),
      error => setSnapshot({ path, value: null, error: error.message }))
  }, [path])
  return snapshot?.path === path ? snapshot : undefined
}

function useNow() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])
  return now
}

function useAction(id: string) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const busy = useRef(false)
  async function run<T>(action: string, body: Record<string, unknown> = {}): Promise<T | undefined> {
    if (busy.current) return
    busy.current = true
    setError('')
    setPending(true)
    try { return await invoke<T>(action, { id, ...body }) }
    catch (failure) { setError(optionalMessage(failure)) }
    finally { setPending(false); busy.current = false }
  }
  return { run, error, pending, setError }
}
type Action = ReturnType<typeof useAction>

function Notice({message}: {message?: string}) {
  return message ? <p className="notice" role="alert">{message}</p> : null
}
function Panel({title, children, className = ''}: {title: string; children: ReactNode; className?: string}) {
  return <section className={`panel ${className}`}><h2>{title}</h2>{children}</section>
}
function Timer({state, now}: {state: State; now: number}) {
  const seconds = Math.max(0, Math.ceil((state.paused ? state.remaining : state.deadline - now) / 1000))
  return <div className="clock"><span>{state.paused ? '일시정지' : state.round?.closed ? '라운드 종료' : '남은 시간'}</span>
    <strong>{state.round?.closed ? '00:00' : `${String(Math.floor(seconds / 60)).padStart(2,'0')}:${String(seconds % 60).padStart(2,'0')}`}</strong></div>
}

function Meter({word, score, threshold = defaultHintThreshold}: Hint & {threshold?: number}) {
  return <div className={`meter ${score >= threshold ? 'high' : ''}`}><div><span>{word}</span><strong>{score.toFixed(1)}%</strong></div>
    <div className="track" role="meter" aria-label={word} aria-valuemin={0} aria-valuemax={100} aria-valuenow={score}>
      <span style={{width: `${score}%`}} /></div></div>
}
function Ranked({scores, mine, solved = []}: {scores: Scores; mine?: string; solved?: string[]}) {
  const ranking = teams.slice().sort((a, b) => scores[b].points - scores[a].points || scores[b].correct - scores[a].correct || scores[a].wrong - scores[b].wrong || Number(a) - Number(b))
  return <ol className="ranking">{ranking.map((team, index) => <li key={team} className={mine === team ? 'mine' : ''}>
    <span className="rank">{String(index + 1).padStart(2, '0')}</span><b>{teamLabel(team)}</b><small>{solved.includes(team) ? '정답' : `정답 ${scores[team].correct} · 오답 ${scores[team].wrong}`}</small><strong>{scores[team].points}점</strong>
  </li>)}</ol>
}

function Arena({state, now, answer, display = false, showRanking = true}: {state: State; now: number; answer?: string; display?: boolean; showRanking?: boolean}) {
  const r = state.round
  return <>
    <div className="arena-title"><div><p className="kicker">{r?.number ? `ROUND ${String(r.number).padStart(2,'0')} / ${state.totalRounds ?? 10}` : `STAGE ${String(state.stage).padStart(2, '0')}`}</p>
      <h1>{stages[state.stage]}</h1>
      {r && <p className="muted">{r.number ? `${teamLabel(r.host)} 출제` : '교수자 출제'}</p>}</div><Timer state={state} now={now}/></div>
    {r && <Panel title={r.closed && !display ? '공개 정답' : '숨겨진 단어'}>
      <div className="secret" aria-label={r.closed && !display ? undefined : '숨겨진 단어'}>{r.closed && !display ? answer || '정답을 불러오는 중…' : '？ ？ ？ ？'}</div>
      {r.phase && !r.closed && <div className="phase-panel" data-phase={r.phase}>
        <div className="between"><strong>{r.phase === 'hint' ? '힌트 제시' : '정답 추리'}</strong>
          {r.number === 2 && <span className="tag">승점 두 배</span>}</div>
        <ol className="phase-steps" aria-label="추리 차수">{[1,2,3].map(attempt=>
          <li key={attempt} aria-current={attempt === r.attempt ? 'step' : undefined}>{attempt}차</li>)}</ol>
        <p>{r.phase === 'hint' ? `유사도 ${r.threshold ?? 85}% 이상, 제한 시간 종료 또는 힌트 한도 도달 시 추리 시작` : '각 조는 한 번 제출할 수 있습니다.'}</p>
      </div>}
      <div className="between"><h3>공개 힌트</h3><span className="tag">{r.hints.length - (r.hintStart ?? 0)} / {r.limit}</span></div>
      {r.hints.length ? r.hints.map((entry, index) => <Meter key={index} {...entry} threshold={r.threshold ?? 85}/>) : <p className="muted">아직 공개된 힌트가 없습니다.</p>}
      {r.hintClosed && !r.closed && <p className="muted">힌트 제출이 끝났습니다. 조장 기기 한 대로 이번 차수의 답을 제출하세요.</p>}
      {r.solved.length > 0 && <p className="status-callout" role="status">제출한 답 중에 정답이 있습니다. · {r.solved.length}개 조 정답</p>}
      {!!r.gains && !display && <p className="muted">{teams.map(team => `${teamLabel(team)} ${r.gains?.[team] ?? 0}점`).join(' · ')}</p>}
    </Panel>}
    {showRanking && (display || state.stage >= 4 || state.stage === 2 && !!r) && <Panel title={state.stage === 2 ? '모의 순위' : '실시간 순위'}>
      <Ranked scores={state.stage === 2 && r?.trial ? r.trial : state.scores} solved={r?.solved}/>
    </Panel>}
  </>
}

function Lobby({member, room, user, now}: {member: Member; room: Room; user: User; now: number}) {
  return <Panel title={`TEAM ${member.team.padStart(2, '0')}`}><p className="muted">{member.name} 님 · {room.leader === user.uid ? '조장' : '조원'}</p>
    <ul className="roster">{room.roster.map(student => <li key={student.id}><span>{student.name}{student.uid && student.uid === room.leader && <small>조장</small>}</span>
      <span className={student.uid && now - (student.seen || 0) < 70000 ? 'online' : 'muted'}>{student.uid && now - (student.seen || 0) < 70000 ? '접속 중' : '미접속'}</span></li>)}</ul>
  </Panel>
}

function RulesGuide({expanded = false}: {expanded?: boolean}) {
  return <details className="guide" open={expanded || undefined}>
    <summary>게임 방법</summary>
    <ol className="guide-steps">
      <li><strong>유사도 읽기</strong><span>정답과 비교 단어가 뜻이나 개념에서 가까울수록 점수가 높습니다. 같은 개념의 한영 용어나 약어는 100%입니다.</span></li>
      <li><strong>출제하기</strong><span>실전은 3라운드입니다. 각 조에 주어진 후보 4개 중 하나에 투표하고 조장이 정답을 확정합니다. 출제 차례에는 조장이 팀에서 고른 힌트를 공개합니다. 기본 기준인 {defaultHintThreshold}% 이상에 도달하면 바로 추리로 넘어갑니다. 힌트 제출 한도에 도달하거나 시간이 끝나도 추리를 시작합니다.</span></li>
      <li><strong>사전을 찾아 조장에게 공유하기</strong><span>공개 힌트를 읽고 게임 안 재료용어사전에서 후보를 찾아 말로 공유하세요. 조원 기기는 사전 열람에 쓰고, 힌트와 답은 조장 기기 한 대에서만 제출합니다. 외부 검색과 유사도 도구는 사용하지 않습니다.</span></li>
      <li><strong>배점 확인하기</strong><span>맞힌 조마다 1점, 오답은 0점입니다. 아무도 못 맞히면 유효한 힌트를 낸 출제 조에 1차 1점, 2차 2점, 3차 3점이 누적됩니다. 정답이 나오거나 3차가 끝나면 라운드가 끝납니다. 2라운드에서는 모든 승점이 두 배입니다.</span></li>
    </ol>
  </details>
}

const rehearsalProblems = [
  {answer: '적층결함', clues: ['결정면', '부분전위', '적층결함에너지']},
  {answer: '나선전위', clues: ['선결함', '전위선', '버거스벡터']},
  {answer: '버거스벡터', clues: ['슬립', '전위', '격자변위']},
  {answer: '쌍정', clues: ['결정면', '대칭', '쌍정계면']},
  {answer: '석출상', clues: ['시효', '과포화고용체', '석출']},
  {answer: '가공경화', clues: ['소성변형', '전위밀도', '전위집적']},
  {answer: '결정립미세화', clues: ['강도', '항복강도', '홀페치관계']},
  {answer: '마르텐사이트', clues: ['담금질', '급랭', '무확산변태']}
]
const cleanTerm = (word: string) => word.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')

function Rehearsal({id, disabled}: {id: string; disabled: boolean}) {
  const [round, setRound] = useState(1)
  const [attempt, setAttempt] = useState(1)
  const [phase, setPhase] = useState<'ready' | 'hint' | 'guess' | 'done'>('ready')
  const [problem, setProblem] = useState(rehearsalProblems[0])
  const [hints, setHints] = useState<Hint[]>([])
  const [guesses, setGuesses] = useState<string[]>([])
  const [hintStart, setHintStart] = useState(0)
  const [scores, setScores] = useState([0, 0])
  const [word, setWord] = useState('')
  const [feedback, setFeedback] = useState('')
  const action = useAction(id)
  const virtualHost = round === 1
  const host = round
  const guesser = virtualHost ? 2 : 1
  const hasNewHint = hints.length > hintStart
  const locked = disabled || action.pending

  function start() {
    if (virtualHost) setProblem(rehearsalProblems[Math.floor(Math.random() * rehearsalProblems.length)])
    setAttempt(1)
    setHints([])
    setGuesses([])
    setHintStart(0)
    setWord('')
    setFeedback('')
    action.setError('')
    setPhase('hint')
  }

  async function publishHint() {
    const clue = virtualHost ? problem.clues[attempt - 1] : word.trim()
    if (!clue || hints.some(hint => cleanTerm(hint.word) === cleanTerm(clue))) {
      action.setError('새로운 힌트를 입력하세요.')
      return
    }
    const result = await action.run<{score: number}>('practice', {base: problem.answer, word: clue})
    if (!result) return
    if (result.score === 100) {
      action.setError('정답과 같은 단어는 힌트로 낼 수 없습니다.')
      return
    }
    setHints(previous => [...previous, {word: clue, score: result.score}])
    setWord('')
    if (virtualHost || result.score >= defaultHintThreshold || hints.length + 1 - hintStart >= 10) setPhase('guess')
  }

  async function submitGuess() {
    // The virtual guesser uses public clues and excludes earlier guesses.
    const candidates = rehearsalProblems.filter(item => !guesses.includes(item.answer))
    const matches = (item: typeof problem) => hints.filter(hint => item.clues.some(clue => cleanTerm(clue) === cleanTerm(hint.word))).length
    const guess = virtualHost ? word.trim() : candidates.sort((a, b) => matches(b) - matches(a))[0]?.answer
    if (!guess) return
    const result = await action.run<{score: number}>('practice', {base: problem.answer, word: guess})
    if (!result) return
    const correct = result.score === 100
    const points = (correct ? 1 : attempt) * (round === 2 ? 2 : 1)
    const team = correct ? guesser : host
    setScores(previous => previous.map((score, index) => index + 1 === team ? score + points : score))
    setGuesses(previous => [...previous, guess])
    setFeedback(`${guesser}조 제출 ‘${guess}’ · ${correct ? '정답' : '오답'} · ${team}조 +${points}점`)
    setWord('')
    if (correct || attempt === 3) setPhase('done')
    else {
      setAttempt(attempt + 1)
      setHintStart(hints.length)
      setPhase('hint')
    }
  }

  return <Panel title="1조·2조 실전 예행연습" className="training-panel">
    <p>{virtualHost ? '가상 1조가 출제합니다. 직접 2조의 답을 제출하세요.' : '직접 2조의 문제를 출제하세요. 가상 1조가 공개 힌트를 보고 추리합니다.'}</p>
    <p className="phase-label">{round}라운드 · {attempt}차 · 1조 {scores[0]}점 · 2조 {scores[1]}점</p>
    {phase === 'ready' && <>
      {!virtualHost && <label>2조 정답<select value={problem.answer} onChange={event => {
        const next = rehearsalProblems.find(item => item.answer === event.target.value)
        if (next) setProblem(next)
      }}>{rehearsalProblems.map(item => <option key={item.answer}>{item.answer}</option>)}</select></label>}
      <button className="primary" disabled={locked} onClick={start}>{host}조 문제 출제 시작</button>
    </>}
    {!virtualHost && phase !== 'ready' && <p>우리 조 정답 <strong>{problem.answer}</strong></p>}
    {hints.map(hint => <Meter key={hint.word} {...hint}/>)}
    {phase === 'hint' && (virtualHost
      ? <button className="primary" disabled={locked} onClick={() => void publishHint()}>1조 힌트 공개</button>
      : <form className="row" onSubmit={event => {event.preventDefault(); void publishHint()}}>
        <label className="grow">공개할 힌트<input value={word} maxLength={80} required onChange={event => setWord(event.target.value)}/></label>
        <button className="primary" disabled={locked || !word.trim()}>힌트 제출</button>
        <button type="button" disabled={locked || !hasNewHint} onClick={() => {setWord(''); setPhase('guess')}}>1조 추리 시작</button>
      </form>)}
    {phase === 'guess' && (virtualHost
      ? <form className="row" onSubmit={event => {event.preventDefault(); void submitGuess()}}>
        <label className="grow">2조 정답 입력<input value={word} maxLength={80} required onChange={event => setWord(event.target.value)}/></label>
        <button className="primary" disabled={locked || !word.trim()}>답 제출</button>
      </form>
      : <button className="primary" disabled={locked} onClick={() => void submitGuess()}>가상 1조 답안 확인</button>)}
    {action.pending && <p role="status">유사도 확인 중…</p>}
    <Notice message={action.error}/>
    {feedback && <p className="status-callout" role="status">{feedback}</p>}
    {phase === 'done' && <>
      <p>라운드 종료 · 정답 <strong>{problem.answer}</strong></p>
      <button className="primary" disabled={locked} onClick={() => {
        setPhase('ready')
        setFeedback('')
        setHints([])
        setAttempt(1)
        if (virtualHost) setRound(2)
        else {setRound(1); setScores([0, 0])}
      }}>{virtualHost ? '2라운드 · 내가 출제하기' : '예행연습 다시 시작'}</button>
    </>}
  </Panel>
}

function Practice({id, uid, disabled, mock = false}: {id: string; uid: string; disabled: boolean; mock?: boolean}) {
  const historyKey = `matsci-practice:${id}:${uid}:${mock ? "mock" : "free"}`
  const [base, setBase] = useState('')
  const [word, setWord] = useState('')
  const [history, setHistory] = useState<(Hint & {base: string})[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(historyKey) || '[]') }
    catch { return [] }
  })
  const action = useAction(id)
  async function compare(event: FormEvent) {
    event.preventDefault()
    const result = await action.run<{score: number}>('practice', {base, word})
    if (result) {
      const entries = [{base, word, score: result.score}, ...history].slice(0, 300)
      setHistory(entries)
      sessionStorage.setItem(historyKey, JSON.stringify(entries))
      setWord('')
    }
  }
  return <Panel title={mock ? '나만의 모의 게임' : '개인 연습'} className="training-panel">
    <p className="muted">{mock ? '정답 단어를 직접 정하고, 여러 단어를 넣어 어떤 힌트가 가장 가까운지 비교하세요. 기록은 내 화면에만 보이므로 본게임 점수에 반영되지 않습니다.' : '두 단어를 입력하면 본게임과 같은 모델로 유사도를 계산합니다.'}</p>
    <div className="row" aria-label="정답 예시">{practiceExamples.map(example => <button type="button" key={example} aria-pressed={base === example} onClick={() => setBase(example)}>{example}</button>)}</div>
    <form onSubmit={compare} className="formgrid">
      <label>내가 정한 정답<input value={base} onChange={e => setBase(e.target.value)} placeholder="한글 또는 영어 용어" required maxLength={80}/></label>
      <label>비교 단어<input value={word} onChange={e => setWord(e.target.value)} placeholder="직접 입력" required maxLength={80}/></label>
      <button className="primary" disabled={disabled || action.pending || !base.trim() || !word.trim()}>{action.pending ? '유사도 계산 중…' : '유사도 확인'}</button>
    </form>
    <Notice message={action.error}/>
    {!!history.length && <><div className="between"><h3>내 비교 기록</h3><button onClick={() => {setHistory([]); sessionStorage.removeItem(historyKey)}}>기록 초기화</button></div>
      {history.slice().sort((a,b) => b.score-a.score).map((entry,i) => <Meter key={i} word={`${entry.base} / ${entry.word}`} score={entry.score}/>)}</>}
  </Panel>
}

function SelectWord({room, uid, action, disabled}: {room: Room; uid: string; action: Action; disabled: boolean}) {
  const leader = room.leader === uid
  return <Panel title="우리 조 출제 단어">
    <p className="muted">후보 {room.candidates?.length ?? 4}개 중 하나에 투표하세요. 조장이 최종 확정합니다.</p>
    {room.selected && <p className="online">확정 · {room.selected.ko.replace(/\s+/gu, '')}</p>}
    <div className="choices">{room.candidates?.map(word => <article key={word.id}>
      <span className="tag">난이도 {word.difficulty}</span><h3>{word.ko.replace(/\s+/gu, '')}</h3>
      <div className="row"><button disabled={disabled || !!room.selected || action.pending} onClick={() => action.run('vote',{word: word.id})}>
        {room.votes?.[uid] === word.id ? '내 투표' : '투표'} · {Object.values(room.votes || {}).filter(id => id === word.id).length}</button>
      {leader && <button className="primary" disabled={disabled || !!room.selected || action.pending} onClick={() => action.run('choose',{word: word.id})}>확정</button>}</div>
    </article>)}</div>
  </Panel>
}

function WordForm({round, action, room, uid, admin = false, disabled = false}: {round: Round; action: Action; room?: Room; uid?: string; admin?: boolean; disabled?: boolean}) {
  const [word, setWord] = useState('')
  const [feedback, setFeedback] = useState<{ correct: boolean; points: number }>()
  const host = admin || room?.team === round.host
  const leader = admin || room?.leader === uid
  const closed = round.closed || !!room && round.solved.includes(room.team) || host && round.hintClosed
  const submitted = !!room && round.submitted?.includes(room.team)
  const waitingForHints = !!round.phase && !host && round.phase === 'hint'
  const singleDevice = !!round.phase && !leader
  const canType = !closed && !submitted && !waitingForHints && !singleDevice
  const proposals = room?.proposals?.round === round.key ? room.proposals.entries : []
  const kind = host ? '힌트' : '정답'
  async function submit(event: FormEvent, type: string) {
    event.preventDefault()
    const result = await action.run<{correct?: boolean; points?: number}>(type, {word, round: round.key, attempt: round.attempt, requestId: crypto.randomUUID()})
    if (!result) return
    setWord('')
    if (typeof result.correct === 'boolean') setFeedback({correct: result.correct, points: result.points || 0})
  }
  return <Panel title={host ? '우리 조 출제 차례' : '우리 조 추리 차례'}>
    {canType && !admin && <p className="muted">{leader ? (host ? '팀의 제안을 보고 공개할 힌트를 선택하세요.' : '팀의 제안을 보고 최종 답을 제출하세요.') : (host ? '정답에 가까운 힌트 단어를 조장에게 제안하세요.' : '공개 힌트를 보고 떠오른 답을 조장에게 제안하세요.')}</p>}
    {host && room?.selected && <p>우리 조 정답 <strong>{room.selected.ko.replace(/\s+/gu, '')}</strong></p>}
    {feedback && <p className={feedback.correct ? 'online' : 'notice'}>{feedback.correct ? '정답입니다' : '오답입니다'} · {feedback.points > 0 ? '+' : ''}{feedback.points}점</p>}
    {canType && <form onSubmit={e => submit(e, leader ? host ? 'hint' : 'guess' : 'suggest')} className="row">
      <label className="grow">{kind} 단어<input required maxLength={80} value={word} onChange={e => setWord(e.target.value)}/></label>
      {!admin && !round.phase && <button type={leader ? 'button' : 'submit'} disabled={disabled || !word.trim() || action.pending}
        onClick={leader ? e => submit(e, 'suggest') : undefined}>팀에 제안</button>}
      {leader && <button className="primary" disabled={disabled || !word.trim() || action.pending}>{kind} 제출</button>}
    </form>}
    {waitingForHints && !closed && <p className="muted">힌트가 끝나면 추리가 시작됩니다.</p>}
    {singleDevice && !closed && <p className="status-callout">재료용어사전에서 찾은 단어를 조장에게 말로 제안하세요.</p>}
    {submitted && !closed && leader && <p className="status-callout" role="status">답이 접수됐습니다. 추리 시간이 끝나면 결과가 공개됩니다.</p>}
    {closed && <p className="muted">{room && round.solved.includes(room.team) ? '우리 조가 정답을 맞혔습니다.' : '제출이 끝났습니다.'}</p>}
    {!round.phase && !!proposals.length && <><h3>우리 조 제안</h3><div className="row">
      {proposals.map((p,i) => <button disabled={!canType} key={i} onClick={() => setWord(p.word)}>{p.word} <small>{p.name}</small></button>)}
    </div></>}
  </Panel>
}

function Review({id, round, history}: {id: string; round: State['completed'][number]; history?: History}) {
  const answer = useDoc<{answer:string}>(`sessions/${id}/reveals/${round.key}`)?.value?.answer
  return <details><summary>라운드 {round.number} · {answer || '정답'}</summary>
    {round.hints.map((hint,i) => <Meter key={i} {...hint}/>)}
    <p className="muted">{teams.map(team => `${teamLabel(team)} ${round.gains[team]}점`).join(' · ')}</p>
    {history?.guesses.map((guess,i) => <GuessLine guess={guess} key={i}/>)}
  </details>
}

function Result({state, id, display}: {state: State; id: string; display: boolean}) {
  const top = Math.max(...Object.values(state.scores).map(score => score.points))
  const winners = teams.filter(team => state.scores[team].points === top)
  const [history, setHistory] = useState<History[]>([])
  const action = useAction(id)
  async function load() {
    const report = await action.run<{rounds: History[]}>('results')
    if (report) setHistory(report.rounds)
  }
  return <><Panel title={winners.length > 1 ? '공동 우승' : '최종 우승'} className="winner">
    <strong>{winners.map(teamLabel).join(' · ')}</strong><p>{top}점</p>
  </Panel><Panel title="최종 순위"><Ranked scores={state.scores}/></Panel>
  {!display && <Panel title="라운드 복습">
    {!history.length && <button onClick={load} disabled={action.pending}>정답 제출 기록 불러오기</button>}
    <Notice message={action.error}/>
    {state.completed.map(round => <Review id={id} key={round.key} round={round} history={history.find(entry => entry.number === round.number)}/>)}
  </Panel>}</>
}
function GuessLine({guess}: {guess: Guess}) {
  return <p className="guess-line"><b>{teamLabel(guess.team)}</b> {guess.guess} <span className={guess.correct ? 'online' : 'muted'}>{guess.correct ? '정답' : '오답'} · {guess.points}점</span></p>
}

function Join({id, demo}: {id: string; demo: boolean}) {
  const [name, setName] = useState(demo && testTeam && testTeam !== '1' ? `테스트 ${testTeam}-1` : '')
  const [code, setCode] = useState('')
  const action = useAction(id)
  async function join(e: FormEvent) {
    e.preventDefault()
    if (!auth.currentUser) {
      try { await signInAnonymously(auth) }
      catch (error) { action.setError(optionalMessage(error)); return }
    }
    await action.run('join', {name, code})
  }
  return <Panel title="학생 로그인"><form className="formgrid" onSubmit={join}>
    <label>이름<input autoComplete="off" placeholder={demo ? '등록한 연습 이름 또는 테스트 이름' : '등록된 이름'} required maxLength={40} value={name} onChange={e => setName(e.target.value)}/></label>
    {!demo && <label>개인 코드<input autoComplete="off" placeholder="교수자가 제공한 코드" maxLength={64} value={code} onChange={e => setCode(e.target.value)}/></label>}
    <button className="primary" disabled={action.pending || !name.trim()}>로그인</button>
  </form><Notice message={action.error}/>
  {demo && <p className="muted">교수자가 등록한 연습 이름으로 입장할 수 있습니다. 기본 테스트 이름은 ‘테스트 3-1’처럼 조 번호와 조원 번호를 붙여 입력합니다.</p>}
  </Panel>
}

function Student({id, user, state, now}: {id: string; user: User | null; state: State; now: number}) {
  const membership = useDoc<Member>(user ? `sessions/${id}/members/${user.uid}` : '')
  const member = membership?.value
  const room = useDoc<Room>(member ? `sessions/${id}/teams/${member.team}` : '')?.value
  const action = useAction(id)
  const reveal = useDoc<{answer:string}>(member && state.round?.closed ? `sessions/${id}/reveals/${state.round.key}` : '')?.value
  useEffect(() => {
    if (!member) return
    const ping = () => { void invoke('ping',{id}).catch(() => undefined) }
    ping()
    const timer = setInterval(ping, 35000 + Math.random()*12000)
    return () => clearInterval(timer)
  }, [id, member?.id])
  if (!member || !user) return <><Join id={id} demo={state.demo}/><RulesGuide/></>
  if (!room) return <p role="status">조 정보를 불러오는 중입니다.</p>
  const disabled = state.paused || state.stage !== 0 && now >= state.deadline
  if (state.stage === 5) return <Result id={id} state={state} display={false}/>
  return <div className="columns">
    <div className="stack">
      <Panel title={`${member.name}님 · ${teamLabel(member.team)}`}>
        {state.stage <= 2 && <p>개인 연습을 하면서 실전을 기다리세요. 첫 출제 조의 힌트가 공개되고 추리 시간이 열리면 정답을 제출할 수 있습니다.</p>}
      </Panel>
      {state.stage === 2 ? <div className="arena-title"><h1>모의 게임</h1><Timer state={{...state, round: null}} now={now}/></div>
        : <Arena state={state} now={now} answer={reveal?.answer} showRanking={false}/>}
      <RulesGuide expanded={state.stage === 0}/>
      {state.stage <= 2 && <Practice key={state.stage === 2 ? 2 : 1} id={id} uid={user.uid} disabled={disabled} mock={state.stage === 2}/>}
      {state.stage === 2 && <Rehearsal id={id} disabled={disabled}/>}
      {state.stage === 3 && <SelectWord room={room} uid={user.uid} action={action} disabled={disabled}/>}
      {state.stage === 4 && state.round && <WordForm round={state.round} action={action} room={room} uid={user.uid} disabled={disabled} key={`${state.round.key}:${state.round.attempt ?? 0}:${state.round.phase ?? ""}`}/>}
      {state.stage === 4 && <>
        <DictionaryRule active={!!state.round && !state.round.closed} leader={room.leader === user.uid}/>
        <Dictionary key={room.leader === user.uid ? 'leader' : 'member'} initiallyOpen={room.leader !== user.uid}/>
      </>}
      {state.stage <= 2 && <Dictionary tutorial/>}
      <Notice message={action.error}/>
    </div><aside className="stack"><Lobby member={member} room={room} user={user} now={now}/>
      {state.stage === 4 && <><Panel title="우리 조 점수"><strong className="big">{state.scores[member.team].points}점</strong></Panel>
      <Panel title="실시간 순위"><Ranked scores={state.scores} mine={member.team} solved={state.round?.solved}/></Panel></>}
    </aside>
  </div>
}

const macAdminOrigin = 'http://127.0.0.1:8788'
const macAdmin = import.meta.env.VITE_MAC_ADMIN === 'true' && location.origin === macAdminOrigin
const adminHref = (id: string) => macAdmin || emulated ? href('admin', id) : macAdminOrigin + '/' + href('admin', '')
const publicGameUrl = 'https://grainsize.github.io/matsci-hidden-word/'

function AdminAuth({user}: {user: User | null}) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function login(demo: boolean) {
    setBusy(true)
    setError('')
    try {
      if (demo) {
        if (!user) await signInAnonymously(auth)
        await invoke('demoAdmin')
        await auth.currentUser?.getIdToken(true)
      } else {
        const response = await fetch('/mac-admin-login', {
          method: 'POST', headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({code: password})
        })
        const credentials = await response.json()
        if (!response.ok) throw Error(credentials.error || '교수자 로그인에 실패했습니다.')
        const result = await signInWithEmailAndPassword(auth, credentials.email, credentials.password)
        const claims = (await result.user.getIdTokenResult()).claims
        if (claims.admin !== true) setError('이 계정에 교수자 권한이 없습니다.')
      }
    } catch (failure) { setError(optionalMessage(failure)) }
    finally { setBusy(false) }
  }
  return <Panel title="교수자 로그인">
    {macAdmin && <form className="formgrid" onSubmit={e => { e.preventDefault(); void login(false) }}>
      <label>교수자 비밀번호<input type="password" required inputMode="numeric" pattern="[0-9]{5}" maxLength={5} autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} /></label>
      <button className="primary" disabled={busy}>로그인</button>
    </form>}
    {emulated && <button onClick={() => login(true)} disabled={busy}>로컬 테스트 교수자로 접속</button>}
    <Notice message={error}/>
  </Panel>
}

function AdminHome({id}: {id: string}) {
  const [roster, setRoster] = useState<File | null>(null)
  const [demoStudentName, setDemoStudentName] = useState('')
  const [created, setCreated] = useState<{id: string; codes: Code[]}>()
  const [knownClass, setKnownClass] = useState<{id: string; stage: number} | null>()
  const [localRoster, setLocalRoster] = useState(false)
  const [lookupError, setLookupError] = useState('')
  const preferred = localStorage.getItem('matsci-last-real') || localStorage.getItem('matsci-last-admin') || ''
  const action = useAction(id)

  useEffect(() => {
    if (emulated) return
    let cancelled = false
    void invoke<{session: {id: string; stage: number} | null; localRoster: boolean}>('existingClass', {preferred}).then(result => {
      if (!cancelled) {
        setKnownClass(result.session)
        setLocalRoster(result.localRoster)
      }
    }).catch(failure => {
      if (!cancelled) setLookupError(optionalMessage(failure))
    })
    return () => {cancelled = true}
  }, [preferred])

  async function create(mode: 'practice' | 'reuse' | 'upload') {
    try {
      const body = mode === 'practice' ? {demo: true, demoStudentName: demoStudentName.trim()}
        : mode === 'reuse' ? {reuseRoster: true, preferred}
        : {roster: JSON.parse(await roster!.text())}
      const output = await action.run<{id: string; codes: Code[]}>('create', body)
      if (!output) return
      if (mode !== 'practice') localStorage.setItem('matsci-last-real', output.id)
      if (output.codes.length) setCreated(output)
      else location.hash = href('admin', output.id)
    } catch (failure) { action.setError(optionalMessage(failure)) }
  }

  async function startReal() {
    if (knownClass && knownClass.stage < 5) {
      if (await action.run('publishEntry', {id: knownClass.id})) location.hash = href('admin', knownClass.id)
    } else {
      await create('reuse')
    }
  }

  return <div className="stack">
    <Panel title="연습 모드">
      <div className="formgrid">
        <label>내 연습 이름 (선택)<input value={demoStudentName} onChange={e=>setDemoStudentName(e.target.value)} maxLength={40} placeholder="학생으로 입장할 이름"/></label>
        <button className="primary" onClick={()=>void create('practice')} disabled={action.pending || !!created}>연습 모드 시작</button>
      </div>
      <p className="muted">가상 학생과 조로 예행연습합니다.</p>
    </Panel>
    {!emulated && <Panel title="실전 모드">
      {(knownClass || localRoster) && <button className="primary" onClick={startReal} disabled={action.pending || !!created}>실전 모드 시작</button>}
      {knownClass === undefined && !lookupError && <p role="status">등록된 실전 명단을 확인하는 중입니다.</p>}
      {lookupError && <Notice message={lookupError}/>}
      {knownClass === null && (localRoster
        ? <p>맥에 저장된 수업 명단으로 대기실을 엽니다.</p>
        : <p>이 맥의 다운로드 폴더에 첨부된 materials_teams.json을 저장한 뒤 새로고침하세요.</p>)}
      {knownClass !== undefined && <details open={knownClass === null && !localRoster || undefined}>
        <summary>{knownClass ? '새 명단으로 수업 만들기' : '첫 실전 명단 등록'}</summary>
        <div className="formgrid">
          <label>수업 명단 JSON<input type="file" accept=".json" onChange={e => setRoster(e.target.files?.[0] || null)}/></label>
          <button onClick={()=>void create('upload')} disabled={!roster || action.pending || !!created}>명단 등록</button>
        </div>
      </details>}
      {created && <div className="row"><button onClick={() => saveCodes(created.codes)}>학생 개인 코드 CSV 저장</button>
        <a className="button primary" href={href('admin',created.id)}>실전 대기실 열기</a></div>}
    </Panel>}
    <Notice message={action.error}/>
  </div>
}
const saveCodes = (codes: Code[]) => download('개인-입장-코드.csv', csv([['이름','조','개인 코드'], ...codes.map(c => [c.name,c.team,c.code])]), 'text/csv;charset=utf-8')

function Shares({id, open}: {id: string; open: boolean}) {
  const entry = useAction(id)
  const [published, setPublished] = useState(false)
  const student = new URL(href('',id), macAdmin ? publicGameUrl : location.href).href
  const [qr, setQr] = useState('')
  useEffect(() => { void QRCode.toDataURL(student, {width: 320, margin: 2}).then(setQr) }, [student])
  return <Panel title="학생 접속">
    {qr && <a href={qr} download="matsci-qr.png"><img className="qr" src={qr} alt="학생 접속 QR 코드"/></a>}
    <div className="stack"><a href={student} target="_blank" rel="noreferrer">학생 입장 화면</a>
      <a href={href('display',id)} target="_blank" rel="noreferrer">프로젝터 화면</a>
      {qr && <a href={qr} download="matsci-qr.png">QR 코드 다운로드</a>}
      {open && <button type="button" disabled={entry.pending} onClick={async()=>{
        if (await entry.run('publishEntry')) setPublished(true)
      }}>학생 기본 주소에 이 세션 연결</button>}
      {published && <p role="status">이 세션은 학생 기본 주소에서 바로 입장할 수 있습니다.</p>}
      <Notice message={entry.error}/>
      {location.hostname !== 'localhost' && !emulated && <p className="share-url">{student}</p>}
      {emulated && <p className="muted">이 링크는 실행 중인 로컬 환경에서 사용합니다.</p>}
    </div>
  </Panel>
}
function Settings({rules, action, legacy}: {rules: Rules; action: Action; legacy: boolean}) {
  const [edit, setEdit] = useState(rules)
  const [fields, setFields] = useState(rules.fields.join(', '))
  useEffect(()=>{setEdit(rules); setFields(rules.fields.join(', '))},[rules])
  const controls = [
    ['roundSeconds','라운드 시간 한도(초)'], ['maxHints','차수당 최대 힌트 수'],
    ['minHints','출제 조 득점에 필요한 최소 힌트 수'], ['stop','힌트 종료 유사도(%)'],
    ['wrong','오답 감점'], ['host','출제 조 점수'], ['cooldown','정답 제출 대기(초)']
  ] as const
  const visibleControls = legacy ? controls : controls.slice(0, 4)
  return <details><summary>시간 · 배점 · 출제 범위</summary>
    <form className="formgrid" onSubmit={e=>{e.preventDefault(); void action.run('settings',{rules: {...edit,fields: fields.split(',').map(f=>f.trim()).filter(Boolean)}})}}>
      {stages.map((stage,i)=>i===4 ? <p key={stage} className="muted">본게임 합계 · {edit.roundSeconds * mainRoundCount}초</p> : <label key={stage}>{stage} 시간(초)<input type="number" min="10" max="7200" required value={edit.stageSeconds[i]} onChange={e=>setEdit({...edit,stageSeconds:edit.stageSeconds.map((v,j)=>j===i?+e.target.value:v)})}/></label>)}
      {visibleControls.map(([key,label])=><label key={key}>{label}<input type="number" min="0" required value={edit[key]} onChange={e=>setEdit({...edit,[key]:+e.target.value})}/></label>)}
      {legacy && edit.awards.map((points,i)=><label key={i}>{i === 3 ? '4위 이후' : `${i+1}위`} 점수<input type="number" min="0" max="100" required value={points} onChange={e=>setEdit({...edit,awards:edit.awards.map((v,j)=>j===i?+e.target.value:v)})}/></label>)}
      <label className="wide">포함할 분야, 쉼표로 구분<input placeholder="비워두면 전체 분야" value={fields} onChange={e=>setFields(e.target.value)}/></label>
      <fieldset className="row wide"><legend>난이도</legend>{[1,2,3].map(level=><label key={level} className="check"><input type="checkbox" checked={edit.levels.includes(level)} onChange={e=>setEdit({...edit,levels:e.target.checked?[...edit.levels,level]:edit.levels.filter(v=>v!==level)})}/>{level}</label>)}</fieldset>
      <label className="check wide"><input type="checkbox" checked={edit.codes} onChange={e=>setEdit({...edit,codes:e.target.checked})}/>개인 코드 필수</label>
      <button className="primary" disabled={action.pending}>설정 저장</button>
    </form>
  </details>
}

function parseVocabulary(raw: string, file: string) {
  if (!file.toLowerCase().endsWith('.csv')) return JSON.parse(raw)
  const records: string[][] = []
  let row: string[] = [], field = '', quoted = false
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g,'\n').trimEnd() + '\n'
  for (let i=0; i<text.length; i++) {
    const char = text[i]
    if (char === '"') {
      if (quoted && text[i+1] === '"') { field += '"'; i++ }
      else quoted = !quoted
    } else if (!quoted && (char === ',' || char === '\n')) {
      row.push(field.trim())
      field = ''
      if (char === '\n') { if (row.some(Boolean)) records.push(row); row=[] }
    } else field += char
  }
  const [header,...rows] = records
  if (!header || quoted || rows.some(row => row.length !== header.length)) throw new Error('CSV 열 개수를 확인하세요.')
  return rows.map(row => Object.fromEntries(header.map((key,i)=>[
    key,key === 'difficulty' ? Number(row[i]) : key === 'eligible' ? row[i] !== 'false'
    : key === 'aliases' || key === 'related' ? row[i].split('|').map(v=>v.trim()).filter(Boolean) : row[i]
  ])))
}

function SubmissionOverview({round, live}: {round: Round; live: Live}) {
  return <Panel title="조별 정답 제출">
    <p className={round.solved.length ? 'status-callout' : 'muted'} role="status">
      {round.solved.length ? `제출한 답 중에 정답이 있습니다. · ${round.solved.length}개 조 정답` : '아직 정답을 맞힌 조가 없습니다.'}
    </p>
    <ul className="roster">
      {teams.map(team => {
        const entries = live.guesses.filter(entry => entry.team === team)
        const last = entries.at(-1)
        return <li key={team}><b>{teamLabel(team)}</b>
          {team === round.host ? <small>출제</small> : last ? <span className={last.correct ? 'online' : 'muted'}>
            {last.guess} · {last.correct ? '정답' : '오답'}{last.attempt ? ` · ${last.attempt}차` : ''} · {entries.length}회 제출</span> : <small>미제출</small>}
        </li>
      })}
    </ul>
    <details><summary>전체 제출 기록 확인</summary>{live.guesses.map((guess,i)=><GuessLine guess={guess} key={i}/>)}</details>
  </Panel>
}

function useTeamRoster(id: string) {
  const [roster, setRoster] = useState<Member[]>()
  useEffect(() => onSnapshot(collection(db, `sessions/${id}/teams`), snapshot => {
    setRoster(snapshot.docs.flatMap(entry => (entry.data() as Room).roster.map(member => ({...member, team: entry.id}))))
  }), [id])
  return roster
}

function ProjectedRoster({id}: {id: string}) {
  const roster = useTeamRoster(id)
  if (!roster) return <p role="status">조편성 정보를 불러오는 중입니다.</p>
  return <section className="stack" aria-label="학생 조편성">
    <h1>조편성 결과</h1>
    <div className="projected-roster">{teams.map(team => <Panel key={team} title={teamLabel(team)}>
      <ul>{roster.filter(member => member.team === team).map(member => <li key={member.id}>{member.name}</li>)}</ul>
    </Panel>)}</div>
  </section>
}

function Admin({state, id, now}: {state: State; id: string; now: number}) {
  const control = useDoc<Control>(`sessions/${id}/private/control`)?.value
  const roster = useTeamRoster(id)
  const [hostTeams, setHostTeams] = useState(teams.slice(0, mainRoundCount))
  const live = useDoc<Live>(`sessions/${id}/private/live`)?.value
  const action = useAction(id)
  const [group, setGroup] = useState('1')
  const [points, setPoints] = useState('0')
  const [file, setFile] = useState<File | null>(null)
  const [newRoster, setNewRoster] = useState<File | null>(null)
  const [codes, setCodes] = useState<Code[]>([])
  const [message, setMessage] = useState('')
  async function exportResults(format: string) {
    const result = await action.run<{state: State; rounds: Live[]}>('export')
    if (!result) return
    if (format === 'json') return download('matsci-results.json',JSON.stringify(result,null,2),'application/json')
    const rows: unknown[][] = [['구분','라운드','조','항목','정답 여부','점수 또는 유사도']]
    for (const team of teams) rows.push(['최종','',''+team,'합계','',result.state.scores[team].points])
    for (const round of result.state.completed) {
      rows.push(['정답',round.number,round.host ?? round.number,result.rounds.find(entry=>entry.number===round.number)?.answer || '','',''])
      for (const hint of round.hints) rows.push(['힌트',round.number,round.host ?? round.number,hint.word,'',hint.score])
      for (const team of teams) rows.push(['라운드 점수',round.number,team,'','',round.gains[team]])
    }
    result.rounds.forEach(round=>round.guesses.forEach(g=>rows.push(['정답 제출',round.number,g.team,g.guess,g.correct?'정답':'오답',g.points])))
    download('matsci-results.csv',csv(rows),'text/csv;charset=utf-8')
  }
  async function importFile(type: 'vocab'|'manageRoster') {
    try {
      const selected = type === 'vocab' ? file : newRoster
      if (!selected) return
      const raw = await selected.text()
      const response = await action.run<{codes?: Code[]}>(type,type==='vocab' ? {words:parseVocabulary(raw,selected.name)} : {roster:JSON.parse(raw)})
      if (response) {
        setCodes(response.codes || [])
        setMessage(type==='vocab' ? '용어집을 저장했습니다.' : '새 명단과 입장 코드를 만들었습니다.')
      }
    } catch (failure) { action.setError(optionalMessage(failure)) }
  }
  if (!control || !roster) return <p role="status">관리 정보를 불러오는 중입니다.</p>
  const round = state.round
  const canAdvance = state.stage < 5 && (!round || round.closed) && (state.stage !== 4 || round?.number === (state.totalRounds ?? 10))
    && (state.stage !== 3 || Object.keys(control.selected).length === 10)
  return <div className="columns"><div className="stack">
    <Panel title="게임 진행">
      <ol className="stage-strip" aria-label="진행 단계">{stages.map((stage,index)=><li key={stage} aria-current={index===state.stage ? 'step' : undefined}>{stage}</li>)}</ol>
      <div className="row">
        {canAdvance && <button className="primary" disabled={action.pending || state.stage === 3 && new Set(hostTeams).size !== mainRoundCount} onClick={()=>action.run('stage',{stage:state.stage+1,...(state.stage === 3 ? {hostTeams} : {})})}>{stages[state.stage+1]} 시작</button>}
        {state.stage < 5 && !round?.closed && <button disabled={action.pending} onClick={()=>action.run('pause')}>{state.paused?'재개':'일시정지'}</button>}
        {round?.phase === 'hint' && !round.closed && <button disabled={action.pending || state.paused} onClick={()=>action.run('startGuessing')}>힌트 종료 · 추리 시작</button>}
        {round && !round.closed && <button disabled={action.pending} onClick={()=>action.run('close')}>라운드 종료</button>}
        {state.stage===4 && round?.closed && round.number < (state.totalRounds ?? 10) && <button className="primary" disabled={action.pending} onClick={()=>action.run('next')}>다음 라운드</button>}
      </div>
      <Notice message={action.error}/>
      {state.stage === 3 && <div className="row"><p>{Object.keys(control.selected).length} / 10조 확정</p><button disabled={action.pending || state.paused} onClick={()=>action.run('extendSelection')}>선택 시간 1분 연장</button></div>}
      {state.stage === 3 && <div className="host-picks">{hostTeams.map((team,index)=>
        <label key={index}>라운드 {index+1} 출제 조<select value={team} disabled={index === 0} onChange={event=>setHostTeams(previous=>previous.map((value,i)=>i===index?event.target.value:value))}>
          {teams.filter(option => index === 0 || option !== teams[0]).map(option=><option key={option} value={option}>{teamLabel(option)}</option>)}</select></label>
      )}</div>}
      {state.stage === 3 && new Set(hostTeams).size !== mainRoundCount && <Notice message="출제 조를 서로 다르게 선택하세요."/>}
      {state.stage >= 3 && <details><summary>조별 확정 정답 확인</summary><ul className="roster">{teams.map(team=><li key={team}><b>{teamLabel(team)}</b><span>{control.selected[team]?.ko || '미확정'}</span></li>)}</ul></details>}
      {round && live && <p>현재 라운드 정답 <strong>{live.answer}</strong></p>}
    </Panel>
    {state.stage === 5 ? <Result id={id} state={state} display={false}/> : <Arena state={state} now={now} answer={live?.answer}/>}
    {state.stage === 4 && round && live && <SubmissionOverview round={round} live={live}/>}

    <Panel title="접속 현황"><div className="team-grid">{teams.map(team=>{
      const people = roster.filter(m=>m.team===team)
      return <details key={team}><summary>{teamLabel(team)} · {people.filter(m=>now-(m.seen||0)<70000).length}/{people.length}명</summary>
        <ul className="roster">{people.map(m=><li key={m.id}><span>{m.name} {m.uid && control.leaders[team]===m.uid && <small>조장</small>}</span>
          {m.uid && <div className="row"><button disabled={action.pending} onClick={()=>action.run('leader',{student:m.id})}>조장 지정</button><button disabled={action.pending} onClick={()=>action.run('resetMember',{student:m.id})}>접속 초기화</button></div>}</li>)}</ul></details>
    })}</div></Panel>
  </div><aside className="stack">
    <Shares id={id} open={state.stage < 5}/>
    {state.demo && <Panel title="테스트 조 전환">
      <p className="muted">조를 열고 미리 입력된 가상 학생 이름으로 참가하세요.</p>
      <div className="row">{teams.map(team=><a className="button" key={team} target="_blank" rel="noreferrer" href={`${href('',id)}&test=${team}`}>{teamLabel(team)}</a>)}</div>
    </Panel>}
    <Panel title="세션 관리">
      <Settings rules={control.rules} action={action} legacy={!!round?.number && !round.phase}/>
      <details><summary>조 점수 수정</summary><form className="formgrid" onSubmit={e=>{e.preventDefault();void action.run('points',{team:group,points})}}>
        <label>조<select value={group} onChange={e=>setGroup(e.target.value)}>{teams.map(team=><option key={team} value={team}>{teamLabel(team)}</option>)}</select></label>
        <label>새 총점<input type="number" required value={points} onChange={e=>setPoints(e.target.value)}/></label><button disabled={action.pending}>점수 적용</button>
      </form></details>
      {state.stage === 0 && <details><summary>학생 명단 · 용어집</summary>
        <label>명단 JSON<input type="file" accept=".json" onChange={e=>setNewRoster(e.target.files?.[0] || null)}/></label>
        <button disabled={!newRoster || action.pending} onClick={()=>{if(confirm('명단과 현재 접속을 교체할까요?')) void importFile('manageRoster')}}>명단 교체</button>
        {!!codes.length && <button onClick={()=>saveCodes(codes)}>새 입장 코드 저장</button>}
        <label>용어집 CSV 또는 JSON<input type="file" accept=".json,.csv" onChange={e=>setFile(e.target.files?.[0] || null)}/></label>
        <div className="row"><button disabled={!file || action.pending} onClick={()=>importFile('vocab')}>용어집 교체</button>
        <button disabled={action.pending} onClick={async()=>{const out=await action.run<{words: unknown}>('vocab');if(out) download('materials-vocabulary.json',JSON.stringify(out.words,null,2),'application/json')}}>현재 용어집 받기</button></div>
      </details>}
      <p className="online" role="status">{message}</p>
      <details><summary>내보내기 · 초기화</summary>
        <div className="row"><button disabled={action.pending} onClick={()=>exportResults('csv')}>CSV 내보내기</button><button disabled={action.pending} onClick={()=>exportResults('json')}>JSON 내보내기</button></div>
        <div className="row"><button disabled={action.pending} onClick={()=>{if(confirm('점수와 라운드를 초기화할까요?')) void action.run('reset')}}>게임 초기화</button>
        <button className="danger" disabled={action.pending} onClick={async()=>{if(confirm('이 세션의 명단과 결과를 영구 삭제할까요?')){const done=await action.run('delete');if(done)location.hash=href('admin','')}}}>세션 삭제</button></div>
      </details>
    </Panel>
  </aside></div>
}

function App() {
  const {mode: routeMode,id: explicitId} = useRoute()
  const mode = routeMode === 'practice' ? '' : routeMode
  const [entryId, setEntryId] = useState('')
  const [entryStatus, setEntryStatus] = useState<'loading' | 'waiting' | 'error'>('loading')
  const needsEntry = (!mode || mode === 'display') && !explicitId
  const id = explicitId || (needsEntry ? entryId : '')
  useEffect(() => {
    if (!configured || !needsEntry) return
    let cancelled = false
    const update = () => {
      void invoke<{id: string | null}>('studentEntry').then(result => {
        if (cancelled) return
        if (result.id) setEntryId(result.id)
        setEntryStatus('waiting')
      }).catch(() => { if (!cancelled) setEntryStatus('error') })
    }
    update()
    const timer = setInterval(update, 20000)
    return () => {cancelled = true; clearInterval(timer)}
  }, [needsEntry])
  const [identity, setIdentity] = useState<{user: User | null; admin: boolean}>()
  const [clockOffset, setClockOffset] = useState(0)
  const realNow = useNow()
  const now = realNow + clockOffset
  useEffect(() => onIdTokenChanged(auth, async user => {
    const claims = user ? (await user.getIdTokenResult().catch(() => undefined))?.claims : undefined
    setIdentity({user, admin: claims?.admin === true})
  }), [])
  const snapshot = useDoc<State>(id ? `sessions/${id}` : '')
  const state = snapshot?.value
  const round = state?.round
  useEffect(() => {
    if (!configured || !id) return
    let cancelled = false
    const sync = async () => {
      const before = Date.now()
      const out = await invoke<{time: number}>('clock').catch(() => undefined)
      if (out && !cancelled) setClockOffset(out.time - (before + Date.now())/2)
    }
    void sync()
    const timer = setInterval(sync, 180000)
    return () => {cancelled = true;clearInterval(timer)}
  }, [id])
  useEffect(() => {
    if (!identity?.user || !round || round.closed || state?.paused || now < round.deadline) return
    void invoke('tick',{id}).catch(()=>undefined)
  }, [identity?.user, id, round?.key, round?.closed, state?.paused, !!round && now >= round.deadline])
  let content
  if (!configured) content = <Notice message="Firebase 연결 설정이 필요합니다. 교수자에게 문의하세요."/>
  else if (mode === 'admin' && !macAdmin && !emulated) content = <Panel title="교수자 로그인">
    <p>수업용 맥에서 교수자 화면을 열고 비밀번호 5자리를 입력하세요.</p>
    <a className="button primary" href={adminHref('')}>맥에서 교수자 화면 열기</a>
  </Panel>
  else if (mode === 'admin' && !identity) content = <p role="status">로그인 상태를 확인하고 있습니다.</p>
  else if (mode === 'admin' && !identity?.admin) content = <AdminAuth user={identity?.user || null}/>
  else if (!id && mode === 'admin') content = <AdminHome id={id}/>
  else if (mode === 'display' && needsEntry && (!id || snapshot && !state)) content = <Panel title="프로젝터">
    <p role="status">{entryStatus === 'waiting' ? '연결된 수업이 열리면 자동으로 표시합니다.' : '수업 서버에 연결하는 중입니다.'}</p>
  </Panel>
  else if (needsEntry && (!id || snapshot && !state)) content = <>
    <div className="entry-hero"><p className="kicker">재료과학 단어 유사도 게임</p><h1>MATSCI<br/><span>HIDDEN WORD</span></h1></div>
    <Panel title="학생 로그인" className="entry-panel">
      <p role="status">{entryStatus === 'loading' ? '수업에 연결하는 중입니다.'
        : entryStatus === 'error' ? '수업 서버에 다시 연결하는 중입니다.'
        : '교수자가 수업 대기실을 연결하면 학생 로그인 화면이 자동으로 열립니다.'}</p>
    </Panel>
    <RulesGuide/>
  </>
  else if (!id) content = <Notice message="학생 입장 또는 프로젝터 메뉴를 선택하세요."/>
  else if (!snapshot) content = <p role="status">세션에 연결하는 중입니다.</p>
  else if (!state) content = <Notice message={snapshot.error ? '세션 연결을 확인하세요.' : '세션을 찾을 수 없습니다. 접속 링크를 다시 확인하세요.'}/>
  else if (mode === 'display' && state.stage === 0 && identity?.admin) content = <ProjectedRoster id={id} key={id}/>
  else if (mode === 'display') content = state.stage === 5 ? <Result state={state} id={id} display/> : <Arena state={state} now={now} display/>
  else if (mode === 'admin') content = <Admin state={state} id={id} now={now} key={id}/>
  else if (!identity) content = <p role="status">참가 상태를 확인하는 중입니다.</p>
  else content = <Student id={id} state={state} user={identity.user} now={now} key={id}/>
  return <div className={mode === 'display' ? 'app projector' : 'app'}>
    <header className="header"><a className="brand" href={href('',id)}><span className="mark" aria-hidden="true">M</span><span>MATSCI<span className="accent"> / </span>HIDDEN WORD</span></a>
      <nav aria-label="게임 화면">
        {mode === 'admin' && identity?.admin ? <><a href={href('admin','')}>모드 선택</a><button onClick={()=>void signOut(auth)}>로그아웃</button></>
          : <><a href={href('','')}>학생 입장</a><a href={href('display','')}>프로젝터</a><a href={adminHref(id)}>교수자</a></>}
      </nav></header>
    <main className={!id && mode !== 'admin' ? 'stack entrance' : 'stack'}>{content}</main>
  </div>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>)
