import { StrictMode, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { onIdTokenChanged, signInAnonymously, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth'
import { collection, doc, onSnapshot } from 'firebase/firestore'
import QRCode from 'qrcode'
import { auth, configured, db, emulated, invoke, testTeam } from './firebase'
import type { Control, Guess, Hint, Live, Member, Room, Round, Rules, Scores, State } from './types'
import { Dictionary, DictionaryRule } from './Dictionary'
import './style.css'

import practiceExamples from '../functions/practice-examples.json'

const stages = ['대기실', '개인 연습', '모의 게임', '출제 단어 선택', '본게임', '최종 결과']
const mainRoundCount = 10
const gameTitle = (state: State) => state.stage === 4 && state.gameMode === 'practice' ? '연습 게임' : stages[state.stage]
const similarityThreshold = 65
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
  return <div className="clock"><span>{state.paused ? '일시정지' : state.round?.closed ? '라운드 종료' : state.round?.awaitingNext ? '다음 차 대기' : '남은 시간'}</span>
    <strong>{state.round?.closed ? '00:00' : `${String(Math.floor(seconds / 60)).padStart(2,'0')}:${String(seconds % 60).padStart(2,'0')}`}</strong></div>
}

function Meter({word, score}: Hint) {
  return <div className={`meter ${score >= similarityThreshold ? 'high' : ''}`}><div><span>{word}</span><strong>{score.toFixed(1)}%</strong></div>
    <div className="track" role="meter" aria-label={word} aria-valuemin={0} aria-valuemax={100} aria-valuenow={score}>
      <span style={{width: `${score}%`}} /></div></div>
}
function HintRetryNotice({round}: {round: Round}) {
  const latest = round.hints.at(-1)
  if (round.phase !== 'hint' || round.closed || round.hintClosed || !latest || latest.score >= similarityThreshold) return null
  return <p className="status-callout" role="status" aria-atomic="true">
    힌트 유사도가 {latest.score.toFixed(1)}%로 기준인 {similarityThreshold}%에 미달했습니다. 출제 조는 다른 힌트를 제출해 주세요.
  </p>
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
    <div className="arena-title"><div><p className="kicker">{r?.number ? `출제 순서 ${String(r.number).padStart(2,'0')} / ${state.totalRounds ?? 10}` : `STAGE ${String(state.stage).padStart(2, '0')}`}</p>
      <h1>{gameTitle(state)}</h1>
      {r && <p className="muted">{r.number ? `${teamLabel(r.host)} 출제` : '교수자 출제'}</p>}</div><Timer state={state} now={now}/></div>
    {r && <Panel title={r.closed && r.solved.length > 0 && !display ? '공개 정답' : '숨겨진 단어'}>
      <div className="secret" aria-label={r.closed ? undefined : '숨겨진 단어'}>{r.closed && !r.solved.length ? '맞힌 조가 없어 정답을 공개하지 않습니다.' : r.closed && !display ? answer || '정답을 불러오는 중…' : '？ ？ ？ ？'}</div>
      {r.phase && !r.closed && <div className="phase-panel" data-phase={r.phase}>
        <div className="between"><strong>{r.phase === 'hint' ? '힌트 제시' : '정답 추리'}</strong>
          {r.number > 0 && <span className="tag">정답 {4 - (r.attempt ?? 1)}점</span>}</div>
        <ol className="phase-steps" aria-label="추리 차수">{[1,2,3].map(attempt=>
          <li key={attempt} aria-current={attempt === r.attempt ? 'step' : undefined}>{attempt}차</li>)}</ol>
        <p>{r.phase === 'hint' ? `유사도 ${similarityThreshold}% 이상, 제한 시간 종료 또는 힌트 한도 도달 시 추리 시작` : '각 조는 한 번 제출할 수 있습니다.'}</p>
      </div>}
      <div className="between"><h3>공개 힌트</h3><span className="tag">{r.hints.length - (r.hintStart ?? 0)} / {r.limit}</span></div>
      {r.hints.length ? r.hints.map((entry, index) => <Meter key={index} {...entry}/>) : <p className="muted">아직 공개된 힌트가 없습니다.</p>}
      {!state.paused && now < r.deadline && <HintRetryNotice round={r}/>}
      {r.automaticHint && <div className="phase-panel" role="status"><strong>자동 힌트</strong><p>{r.automaticHint}</p></div>}
      {r.awaitingNext && <p className="status-callout" role="status">{r.attempt}차에서 맞힌 조가 없습니다. 전광판에서 다음 차를 시작하면 답안을 제출할 수 있습니다.</p>}
      {r.hintClosed && !r.closed && !r.awaitingNext && <p className="muted">힌트 제출이 끝났습니다. 조장 기기 한 대로 이번 차수의 답을 제출하세요.</p>}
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

function SimilarityGuide() {
  return <details className="guide">
    <summary>유사도 계산 기준</summary>
    <p>유사도는 숨겨진 정답과 공개 힌트가 얼마나 관련 있는지를 나타내는 게임 점수입니다. 같은 단어쌍은 입력 순서를 바꿔도 같은 점수가 나옵니다.</p>
    <ol className="guide-steps">
      <li><strong>같은 개념 · 100%</strong><span>띄어쓰기와 대소문자 차이를 정리하고 용어집의 한글명, 영어명, 약어, 음역을 비교합니다. 예를 들어 적층결함과 stacking fault, 스태킹폴트는 같은 개념입니다. 정답과 같은 개념은 힌트로 제출할 수 없습니다.</span></li>
      <li><strong>상위 범주와 측정량</strong><span>등록된 상위 범주는 한 단계 위 79%, 두 단계 위 68%, 세 단계 위 60%입니다. 예를 들어 적층결함의 바로 위 범주는 면결함이고, 그 위는 결함입니다. 등록 개념에 율·률·속도·계수·지수를 붙인 측정 용어는 보통 90%입니다. 실전 출제 후보 전 분야에서 검토한 공정·조직·물성·측정 관계에는 78%를 적용하고, 더 구체적인 관계는 별도의 점수를 적용합니다.</span></li>
      <li><strong>뜻과 관계 비교</strong><span>그 밖에는 언어 모델이 용어명과 사전 정의, 등록된 관련어를 읽고 두 표현을 숫자 벡터로 바꿉니다. 벡터의 방향이 가까울수록 모델 점수가 높아집니다. 직접 관련어로 등록된 쌍은 86~95%, 같은 개념군은 58~95% 범위로 보정합니다. 해당 관계가 확인되지 않은 단어쌍의 모델 점수는 최대 84.9%입니다.</span></li>
      <li><strong>게임 진행</strong><span>힌트 유사도가 {similarityThreshold}% 이상이면 추리가 바로 열립니다. 제한 시간이 끝나거나 힌트 제출 한도에 도달해도 추리가 열립니다. 실전 답안은 출제 정답과 유사도가 {similarityThreshold}% 이상이면 인정됩니다. 공개 힌트와 같은 단어는 답안으로 제출할 수 없습니다. 맞힌 조가 있을 때 라운드 종료 후 정답이 공개됩니다.</span></li>
    </ol>
  </details>
}

function RulesGuide({expanded = false}: {expanded?: boolean}) {
  return <><details className="guide" open={expanded || undefined}>
    <summary>게임 방법</summary>
    <ol className="guide-steps">
      <li><strong>유사도 읽기</strong><span>정답과 비교 단어가 뜻이나 개념에서 가까울수록 점수가 높습니다. 같은 개념의 한영 용어나 약어는 100%입니다.</span></li>
      <li><strong>출제하기</strong><span>연습 게임은 1조부터 10조까지 한 문제씩 출제합니다. 본게임은 조 순서를 무작위로 정하고 전 조가 한 문제씩 출제합니다. 각 조는 후보 4개 중 본게임 정답을 확정합니다. 연습 게임에는 남은 후보에서 다른 단어가 배정됩니다. 출제 차례에는 조장이 팀에서 고른 힌트를 공개합니다. {similarityThreshold}% 이상에 도달하면 바로 추리로 넘어갑니다. 힌트 한도까지 모두 {similarityThreshold}% 미만이면 자동 힌트가 공개됩니다. 힌트 한도에 도달하거나 시간이 끝나면 추리를 시작합니다. 이후 다른 조는 공개된 힌트로 최대 세 번 추리합니다. 힌트 제시와 각 추리 차수의 기본 시간은 각각 2분입니다.</span></li>
      <li><strong>사전을 찾아 조장에게 공유하기</strong><span>공개 힌트를 읽고 게임 안 재료용어사전에서 후보를 찾아 말로 공유하세요. 조원 기기는 사전 열람에 쓰고, 힌트와 답은 조장 기기 한 대에서만 제출합니다. 외부 검색과 유사도 도구는 사용하지 않습니다.</span></li>
      <li><strong>배점 확인하기</strong><span>정답을 맞힌 각 조는 1차 3점, 2차 2점, 3차 1점을 받습니다. 오답은 0점입니다. 아무도 못 맞히면 유효한 힌트를 낸 출제 조에 1차 1점, 2차 2점, 3차 3점이 누적됩니다. 정답이 나오거나 3차가 끝나면 다음 조가 출제합니다.</span></li>
    </ol>
  </details><SimilarityGuide/></>
}

function Practice({id, uid, disabled}: {id: string; uid: string; disabled: boolean}) {
  const historyKey = `matsci-practice:${id}:${uid}:free`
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
  return <Panel title="개인 연습" className="training-panel">
    <p className="muted">기준 단어와 비교 단어를 입력해 유사도를 확인하세요. 연습 점수는 본게임에 반영되지 않습니다.</p>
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

function WordForm({round, action, room, uid, practice = false, admin = false, disabled = false}: {round: Round; action: Action; room?: Room; uid?: string; practice?: boolean; admin?: boolean; disabled?: boolean}) {
  const [word, setWord] = useState('')
  const [feedback, setFeedback] = useState<{ correct: boolean; points: number }>()
  const host = admin || room?.team === round.host
  const leader = admin || room?.leader === uid
  const closed = round.closed || !!room && round.solved.includes(room.team) || host && round.hintClosed
  const submitted = !!room && round.submitted?.includes(room.team)
  const waitingForHints = !!round.phase && !host && round.phase === 'hint'
  const singleDevice = !!round.phase && !leader
  const canType = !closed && !round.awaitingNext && !submitted && !waitingForHints && !singleDevice
  const proposals = room?.proposals?.round === round.key ? room.proposals.entries : []
  const kind = host ? '힌트' : '정답'
  const ownAnswer = practice ? room?.practiceAnswer : room?.selected
  async function submit(event: FormEvent, type: string) {
    event.preventDefault()
    const result = await action.run<{correct?: boolean; points?: number}>(type, {word, round: round.key, attempt: round.attempt, requestId: crypto.randomUUID()})
    if (!result) return
    setWord('')
    if (typeof result.correct === 'boolean') setFeedback({correct: result.correct, points: result.points || 0})
  }
  return <Panel title={host ? '우리 조 출제 차례' : '우리 조 추리 차례'}>
    {canType && !admin && <p className="muted">{leader ? (host ? '팀의 제안을 보고 공개할 힌트를 선택하세요.' : '팀의 제안을 보고 최종 답을 제출하세요.') : (host ? '정답에 가까운 힌트 단어를 조장에게 제안하세요.' : '공개 힌트를 보고 떠오른 답을 조장에게 제안하세요.')}</p>}
    {host && ownAnswer && <p>우리 조 정답 <strong>{ownAnswer.ko.replace(/\s+/gu, '')}</strong></p>}
    {feedback && <p className={feedback.correct ? 'online' : 'notice'}>{feedback.correct ? '정답입니다' : '오답입니다'} · {feedback.points > 0 ? '+' : ''}{feedback.points}점</p>}
    {canType && <form onSubmit={e => submit(e, leader ? host ? 'hint' : 'guess' : 'suggest')} className="row">
      <label className="grow">{kind} 단어<input required maxLength={80} value={word} onChange={e => setWord(e.target.value)}/></label>
      {!admin && !round.phase && <button type={leader ? 'button' : 'submit'} disabled={disabled || !word.trim() || action.pending}
        onClick={leader ? e => submit(e, 'suggest') : undefined}>팀에 제안</button>}
      {leader && <button className="primary" disabled={disabled || !word.trim() || action.pending}>{kind} 제출</button>}
    </form>}
    {waitingForHints && !closed && <p className="muted">출제 조가 기준을 넘기면 바로 답안 입력이 열립니다.</p>}
    {!host && round.phase === 'guess' && canType && !disabled &&
      <p className="status-callout" role="status">추리가 시작됐습니다. 지금 답을 제출할 수 있습니다.</p>}
    {singleDevice && !closed && <p className="status-callout">재료용어사전에서 찾은 단어를 조장에게 말로 제안하세요.</p>}
    {submitted && !closed && !round.awaitingNext && leader && <p className="status-callout" role="status">답이 접수됐습니다. 추리 시간이 끝나면 결과가 공개됩니다.</p>}
    {closed && <p className="muted">{room && round.solved.includes(room.team) ? '우리 조가 정답을 맞혔습니다.' : '제출이 끝났습니다.'}</p>}
    {!round.phase && !!proposals.length && <><h3>우리 조 제안</h3><div className="row">
      {proposals.map((p,i) => <button disabled={!canType} key={i} onClick={() => setWord(p.word)}>{p.word} <small>{p.name}</small></button>)}
    </div></>}
  </Panel>
}

function PublishedAnswer({id, round}: {id: string; round: State['completed'][number]}) {
  const answer = useDoc<{answer: string}>(`sessions/${id}/reveals/${round.key}`)?.value?.answer
  return <li><b>{round.number}라운드{round.host ? ` · ${teamLabel(round.host)}` : ""}</b><span>{answer || '불러오는 중…'}</span></li>
}

function PublishedAnswers({id, state, team}: {id: string; state: State; team: string}) {
  const rounds = state.completed.filter(round => round.host !== team && (round.published ??
    Object.entries(round.gains).some(([group, points]) => group !== round.host && points > 0)))
  return <Panel title="다른 조의 출제 정답">
    {rounds.length
      ? <ul className="roster">{rounds.map(round => <PublishedAnswer key={round.key} id={id} round={round}/>)}</ul>
      : <p className="muted">맞힌 조가 있는 라운드의 정답이 여기에 표시됩니다.</p>}
  </Panel>
}

function Result({state}: {state: State}) {
  const top = Math.max(...Object.values(state.scores).map(score => score.points))
  const winners = teams.filter(team => state.scores[team].points === top)
  return <><Panel title={winners.length > 1 ? '공동 우승' : '최종 우승'} className="winner">
    <strong>{winners.map(teamLabel).join(' · ')}</strong><p>{top}점</p>
  </Panel><Panel title="최종 순위"><Ranked scores={state.scores}/></Panel></>
}

function EntryHero() {
  return <div className="entry-hero">
    <p className="kicker">재료과학 단어 유사도 게임</p>
    <h1>MATSCI<span>HIDDEN WORD</span></h1>
  </div>
}

function Join({id, demo}: {id: string; demo: boolean}) {
  const digits = 8
  const requiresNumber = !demo
  const [name, setName] = useState(demo && testTeam && testTeam !== '1' ? `테스트 ${testTeam}-1` : '')
  const [studentNumber, setStudentNumber] = useState('')
  const action = useAction(id)
  async function join(e: FormEvent) {
    e.preventDefault()
    if (!auth.currentUser) {
      try { await signInAnonymously(auth) }
      catch (error) { action.setError(optionalMessage(error)); return }
    }
    const result = await action.run<{solo?: boolean}>('join', {name, studentNumber})
    if (result?.solo) location.hash = href('solo', '')
  }
  return <Panel title="학생 로그인" className="entry-panel"><form className="formgrid" onSubmit={join}>
    <label>이름<input autoComplete="off" placeholder={demo ? '등록한 연습 이름 또는 테스트 이름' : '등록된 이름'} required maxLength={40} value={name} onChange={e => setName(e.target.value)}/></label>
    {requiresNumber && <label>학번<input inputMode="numeric" pattern={`[0-9]{${digits}}`} autoComplete="off" placeholder={`${digits}자리 $학번`} required maxLength={digits} value={studentNumber} onChange={e=>setStudentNumber(e.target.value)}/></label>}
    <button className="primary" disabled={action.pending || !name.trim() || requiresNumber && studentNumber.length !== digits}>로그인</button>
  </form><Notice message={action.error}/>
  {demo && <p className="muted">교수자가 등록한 연습 이름으로 입장할 수 있습니다. 기본 테스트 이름은 ‘테스트 3-1’처럼 조 번호와 조원 번호를 붙여 입력합니다.</p>}
  </Panel>
}

function Student({id, user, state, now}: {id: string; user: User | null; state: State; now: number}) {
  const membership = useDoc<Member>(user ? `sessions/${id}/members/${user.uid}` : '')
  const member = membership?.value
  const room = useDoc<Room>(member ? `sessions/${id}/teams/${member.team}` : '')?.value
  const action = useAction(id)
  const reveal = useDoc<{answer:string}>(member && state.round?.closed && state.round.solved.length > 0 ? `sessions/${id}/reveals/${state.round.key}` : '')?.value
  useEffect(() => {
    if (!member) return
    const ping = () => { void invoke('ping',{id}).catch(() => undefined) }
    ping()
    const timer = setInterval(ping, 35000 + Math.random()*12000)
    return () => clearInterval(timer)
  }, [id, member?.id])
  if (!member || !user) return <div className="stack entrance"><EntryHero/><Join id={id} demo={state.demo}/><RulesGuide/></div>
  if (!room) return <p role="status">조 정보를 불러오는 중입니다.</p>
  const disabled = state.paused || state.stage !== 0 && now >= state.deadline
  async function logout() {
    if (!await action.run('leave')) return
    try { await signOut(auth) }
    catch (error) { action.setError(optionalMessage(error)) }
  }
  const teamReady = state.readyTeams?.includes(member.team) ?? false
  const logoutButton = <button type="button" disabled={action.pending} onClick={() => void logout()}>학생 로그아웃</button>
  if (state.stage === 5) return <>{logoutButton}<Notice message={action.error}/><Result state={state}/><PublishedAnswers id={id} state={state} team={member.team}/></>
  return <div className="columns">
    <div className="stack">
      <Panel title={`${member.name}님 · ${teamLabel(member.team)}`}>
        <div className="row">{logoutButton}</div>
        {state.stage <= 1 && <div className="row">
          <p role="status" className={teamReady ? 'online' : 'muted'}>우리 조 {teamReady ? '준비 완료' : '준비 중'}</p>
          {room.leader === user.uid && <button type="button" className={teamReady ? undefined : 'primary'}
            disabled={action.pending} onClick={() => void action.run('ready', {ready: !teamReady})}>
            {teamReady ? '준비 취소' : '준비 완료'}
          </button>}
        </div>}
        {state.stage === 0 && <p>개인 연습이 열릴 때까지 기다려 주세요.</p>}
      </Panel>
      <Arena state={state} now={now} answer={reveal?.answer} showRanking={false}/>
      <RulesGuide expanded={state.stage === 0}/>
      {state.stage === 1 && <Practice id={id} uid={user.uid} disabled={disabled}/>}
      {state.stage === 3 && <SelectWord room={room} uid={user.uid} action={action} disabled={disabled}/>}
      {state.stage === 4 && state.round && <WordForm round={state.round} action={action} room={room} uid={user.uid} practice={state.gameMode === 'practice'} disabled={disabled} key={`${state.round.key}:${state.round.attempt ?? 0}:${state.round.phase ?? ""}`}/>}
      {state.stage === 4 && <>
        <DictionaryRule active={!!state.round && !state.round.closed} leader={room.leader === user.uid}/>
        <Dictionary key={room.leader === user.uid ? 'leader' : 'member'} initiallyOpen={room.leader !== user.uid}/>
      </>}
      {state.stage < 4 && <Dictionary/>}
      <Notice message={action.error}/>
    </div><aside className="stack"><Lobby member={member} room={room} user={user} now={now}/>
      {state.stage === 4 && <><Panel title="우리 조 점수"><strong className="big">{state.scores[member.team].points}점</strong></Panel>
      <PublishedAnswers id={id} state={state} team={member.team}/>
      <Panel title="실시간 순위"><Ranked scores={state.scores} mine={member.team} solved={state.round?.solved}/></Panel></>}
    </aside>
  </div>
}

const macAdminOrigin = 'http://127.0.0.1:8788'
const macAdmin = import.meta.env.VITE_MAC_ADMIN === 'true' && location.origin === macAdminOrigin
const projectorHref = (id: string, solo = false) => {
  const route = href(solo ? 'solo-display' : 'display', id)
  return macAdmin || emulated ? route : macAdminOrigin + '/' + route
}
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
  return <Panel title="프로젝터 로그인">
    {macAdmin && <form className="formgrid" onSubmit={e => { e.preventDefault(); void login(false) }}>
      <label>프로젝터 암호<input type="password" required inputMode="numeric" pattern="[0-9]{5}" maxLength={5} autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} /></label>
      <button className="primary" disabled={busy}>로그인</button>
    </form>}
    {emulated && <button onClick={() => login(true)} disabled={busy}>로컬 테스트 교수자로 접속</button>}
    <Notice message={error}/>
  </Panel>
}

function AdminHome({id}: {id: string}) {
  const [roster, setRoster] = useState<File | null>(null)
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

  async function create(mode: 'reuse' | 'upload') {
    try {
      const body = mode === 'reuse' ? {reuseRoster: true, preferred}
        : {roster: JSON.parse(await roster!.text())}
      const output = await action.run<{id: string}>('create', body)
      if (!output) return
      localStorage.setItem('matsci-last-real', output.id)
      location.hash = href('display', output.id)
    } catch (failure) { action.setError(optionalMessage(failure)) }
  }

  const canResume = knownClass && knownClass.stage < 5
  const recentSolo = localStorage.getItem('matsci-last-solo-projector')

  async function resume() {
    if (canResume && await action.run('publishEntry', {id: knownClass.id}))
      location.hash = href('display', knownClass.id)
  }

  return <div className="stack">
    {!emulated && <Panel title="수업 열기 · 전광판">
      {canResume && <p>저장된 수업 단계 · {stages[knownClass.stage]}</p>}
      {(knownClass || localRoster) && <div className="row">
        {canResume && <button onClick={resume} disabled={action.pending}>저장된 수업 전광판 열기</button>}
        <button className="primary" onClick={() => void create('reuse')} disabled={action.pending}>새 수업 · 대기실 열기</button>
      </div>}
      {knownClass === undefined && !lookupError && <p role="status">등록된 실전 명단을 확인하는 중입니다.</p>}
      {lookupError && <Notice message={lookupError}/>}
      {knownClass === null && (localRoster
        ? <p>맥에 저장된 학번 포함 명단으로 새 대기실을 엽니다.</p>
        : <p>학번이 포함된 materials_teams.json을 이 맥의 다운로드 폴더에 저장한 뒤 새로고침하세요.</p>)}
      {knownClass !== undefined && <details open={knownClass === null && !localRoster || undefined}>
        <summary>{knownClass ? '새 명단으로 수업 만들기' : '첫 실전 명단 등록'}</summary>
        <div className="formgrid">
          <label>수업 명단 JSON<input type="file" accept=".json" onChange={e => setRoster(e.target.files?.[0] || null)}/></label>
          <button onClick={()=>void create('upload')} disabled={!roster || action.pending}>명단 등록</button>
        </div>
      </details>}
    </Panel>}
    {recentSolo && <Panel title="최근 전광판">
      <a className="button" href={projectorHref(recentSolo, true)}>0조 전광판 다시 열기</a>
    </Panel>}
    <Notice message={action.error}/>
  </div>
}

function Shares({id, open}: {id: string; open: boolean}) {
  const entry = useAction(id)
  const [published, setPublished] = useState(false)
  const [copyMessage, setCopyMessage] = useState('')
  const student = new URL(href('',id), macAdmin ? publicGameUrl : location.href).href
  const [qr, setQr] = useState('')
  useEffect(() => { void QRCode.toDataURL(student, {width: 320, margin: 2}).then(setQr) }, [student])
  return <Panel title="학생 접속">
    {qr && <a href={qr} download="matsci-qr.png"><img className="qr" src={qr} alt="학생 접속 QR 코드"/></a>}
    <div className="stack"><a href={student} target="_blank" rel="noreferrer">학생 입장 화면</a>
      <button type="button" onClick={async () => {
        try {
          await navigator.clipboard.writeText(student)
          setCopyMessage('학생 링크를 복사했습니다.')
        } catch {
          setCopyMessage('아래 학생 주소를 복사해 주세요.')
        }
      }}>학생 링크 복사</button>
      {copyMessage && <p role="status">{copyMessage}</p>}
      {qr && <a href={qr} download="matsci-qr.png">QR 코드 다운로드</a>}
      {open && <button type="button" disabled={entry.pending} onClick={async()=>{
        if (await entry.run('publishEntry')) setPublished(true)
      }}>학생 기본 주소에 이 세션 연결</button>}
      {published && <p role="status">이 세션은 학생 기본 주소에서 바로 입장할 수 있습니다.</p>}
      <Notice message={entry.error}/>
      <p className="share-url">{student}</p>
      {emulated && <p className="muted">이 링크는 실행 중인 로컬 환경에서 사용합니다.</p>}
    </div>
  </Panel>
}
function Settings({rules, action, legacy}: {rules: Rules; action: Action; legacy: boolean}) {
  const [edit, setEdit] = useState(rules)
  const [fields, setFields] = useState(rules.fields.join(', '))
  useEffect(()=>{setEdit(rules); setFields(rules.fields.join(', '))},[rules])
  const controls = [
    ['roundSeconds','라운드 전체 시간(초)'], ['maxHints','라운드당 최대 힌트 수'],
    ['minHints','출제 조 득점에 필요한 최소 힌트 수'],
    ['wrong','오답 감점'], ['host','출제 조 점수'], ['cooldown','정답 제출 대기(초)']
  ] as const
  const visibleControls = legacy ? controls : controls.slice(0, 3)
  return <details><summary>시간 · 배점 · 출제 범위</summary>
    <form className="formgrid" onSubmit={e=>{e.preventDefault(); void action.run('settings',{rules: {...edit,fields: fields.split(',').map(f=>f.trim()).filter(Boolean)}})}}>
      {stages.map((stage,i)=>i===2 ? null : i===4 ? <p key={stage} className="muted">연습 게임과 본게임 각각 최대 {edit.roundSeconds * mainRoundCount}초</p> : <label key={stage}>{stage} 시간(초)<input type="number" min="10" max="7200" required value={edit.stageSeconds[i]} onChange={e=>setEdit({...edit,stageSeconds:edit.stageSeconds.map((v,j)=>j===i?+e.target.value:v)})}/></label>)}
      <p className="muted">힌트 제시와 각 추리 차수에 각각 {Math.ceil(edit.roundSeconds / 4)}초를 줍니다. 힌트와 답안의 통과 기준은 {similarityThreshold}%입니다.</p>
      {visibleControls.map(([key,label])=><label key={key}>{label}<input type="number" min="0" required value={edit[key]} onChange={e=>setEdit({...edit,[key]:+e.target.value})}/></label>)}
      {legacy && edit.awards.map((points,i)=><label key={i}>{i === 3 ? '4위 이후' : `${i+1}위`} 점수<input type="number" min="0" max="100" required value={points} onChange={e=>setEdit({...edit,awards:edit.awards.map((v,j)=>j===i?+e.target.value:v)})}/></label>)}
      <label className="wide">포함할 분야, 쉼표로 구분<input placeholder="비워두면 전체 분야" value={fields} onChange={e=>setFields(e.target.value)}/></label>
      <fieldset className="row wide"><legend>난이도</legend>{[1,2,3].map(level=><label key={level} className="check"><input type="checkbox" checked={edit.levels.includes(level)} onChange={e=>setEdit({...edit,levels:e.target.checked?[...edit.levels,level]:edit.levels.filter(v=>v!==level)})}/>{level}</label>)}</fieldset>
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
  const attempt = round.attempt ?? 1
  const submittedTeams = new Set(live.guesses.filter(entry => (entry.attempt ?? 1) === attempt).map(entry => entry.team))
  return <Panel title="조별 정답 제출">
    <p className={round.solved.length ? 'status-callout' : 'muted'} role="status">
      {round.solved.length ? `제출한 답 중에 정답이 있습니다. · ${round.solved.length}개 조 정답` : round.closed ? '정답을 맞힌 조가 없습니다.' : `이번 차수 제출 · ${submittedTeams.size}개 조`}
    </p>
    <details key={round.key}>
      <summary>단어 보기</summary>
      <ul className="roster">
        {teams.map(team => {
          const last = live.guesses.filter(entry => entry.team === team).at(-1)
          const submittedAttempt = last?.attempt ?? 1
          return <li key={team}><b>{teamLabel(team)}</b>
            {team === round.host ? <small>출제</small> : last
              ? <span>{last.guess}{round.phase && ` · ${submittedAttempt}차`}
                {round.closed ? ` · ${last.correct ? '정답' : '오답'}` : submittedAttempt < attempt ? ' · 이번 차수 미제출' : ''}</span>
              : <small>미제출</small>}
          </li>
        })}
      </ul>
      <details><summary>전체 제출 기록</summary>
        {live.guesses.map((guess,i) => <p className="guess-line" key={i}><b>{teamLabel(guess.team)}</b> {guess.guess} · {guess.attempt ?? 1}차</p>)}
      </details>
    </details>
  </Panel>
}

function useTeamRoster(id: string) {
  const [roster, setRoster] = useState<Member[]>()
  useEffect(() => onSnapshot(collection(db, `sessions/${id}/teams`), snapshot => {
    setRoster(snapshot.docs.flatMap(entry => (entry.data() as Room).roster.map(member => ({...member, team: entry.id}))))
  }), [id])
  return roster
}

function ProjectedRoster({roster, readyTeams}: {roster: Member[]; readyTeams: string[]}) {
  return <section className="stack" aria-label="학생 조편성">
    <h1>조편성 결과</h1>
    <p role="status">준비 완료 {readyTeams.length} / {teams.length}조</p>
    <div className="projected-roster">{teams.map(team => <Panel key={team} title={teamLabel(team)}>
      <p className={readyTeams.includes(team) ? 'online' : 'muted'}>{readyTeams.includes(team) ? '준비 완료' : '준비 중'}</p>
      <ul>{roster.filter(member => member.team === team).map(member => <li key={member.id}>{member.name}</li>)}</ul>
    </Panel>)}</div>
  </section>
}

function Admin({state, id, now}: {state: State; id: string; now: number}) {
  const control = useDoc<Control>(`sessions/${id}/private/control`)?.value
  const roster = useTeamRoster(id)
  const live = useDoc<Live>(`sessions/${id}/private/live`)?.value
  const action = useAction(id)
  const [group, setGroup] = useState('1')
  const [points, setPoints] = useState('0')
  const [file, setFile] = useState<File | null>(null)
  const [newRoster, setNewRoster] = useState<File | null>(null)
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
      const response = await action.run(type,type==='vocab' ? {words:parseVocabulary(raw,selected.name)} : {roster:JSON.parse(raw)})
      if (response) {
        setMessage(type==='vocab' ? '용어집을 저장했습니다.' : '새 명단을 등록했습니다.')
      }
    } catch (failure) { action.setError(optionalMessage(failure)) }
  }
  if (!control || !roster) return <p role="status">관리 정보를 불러오는 중입니다.</p>
  const round = state.round
  const nextStage = state.stage === 1 || state.stage === 2 ? 3 : state.stage + 1
  const canAdvance = state.stage < 5 && (!round || round.closed) && (state.stage !== 4 || round?.number === (state.totalRounds ?? 10))
    && (state.stage !== 3 || Object.keys(control.selected).length === 10)
  const practiceComplete = state.stage === 4 && state.gameMode === 'practice' && canAdvance
  return <div className="columns"><div className="stack">
    <Panel title="게임 진행">
      <ol className="stage-strip" aria-label="진행 단계">{[0,1,3,4,5].map(index => <li key={index} aria-current={index === state.stage || index === 1 && state.stage === 2 ? 'step' : undefined}>{index === 4 ? state.stage === 4 ? gameTitle(state) : '연습 게임 · 본게임' : stages[index]}</li>)}</ol>
      <div className="row">
        {canAdvance && <button className="primary" disabled={action.pending} onClick={()=>practiceComplete ? action.run('startMain') : action.run('stage',{stage:nextStage})}>{practiceComplete ? '본게임' : nextStage === 4 ? '연습 게임' : stages[nextStage]} 시작</button>}
        {(state.stage === 3 || state.stage === 4) && <button type="button" disabled={action.pending} onClick={() => {
          const message = state.stage === 3
            ? '후보와 투표를 초기화하고 개인 연습으로 돌아갈까요?'
            : '게임의 힌트, 제출 기록, 점수를 초기화하고 출제 단어를 다시 선택할까요?'
          if (confirm(message)) void action.run('backStage', {stage: state.stage})
        }}>{state.stage === 3 ? '출제 선택 취소 · 개인 연습으로' : '게임 취소 · 출제 단어 선택으로'}</button>}
        {state.stage !== 0 && <button type="button" disabled={action.pending} onClick={() => {
          if (confirm('게임 기록과 점수를 초기화하고 대기실로 돌아갈까요? 학생 접속은 유지됩니다.'))
            void action.run('reset')
        }}>대기실로 돌아가기</button>}
        {state.stage < 5 && !round?.closed && !round?.awaitingNext && <button disabled={action.pending} onClick={()=>action.run('pause')}>{state.paused?'재개':'일시정지'}</button>}
        {round?.awaitingNext && <button className="primary" disabled={action.pending}
          onClick={() => void action.run('startNextAttempt', {round: round.key, attempt: round.attempt})}>
          {(round.attempt ?? 1) + 1}차 추리 시작
        </button>}
        {round && !round.closed && <button disabled={action.pending} onClick={()=>action.run('close')}>라운드 종료</button>}
        {state.stage===4 && round?.closed && round.number < (state.totalRounds ?? 10) && <button className="primary" disabled={action.pending} onClick={()=>action.run('next')}>다음 조 출제</button>}
      </div>
      <Notice message={action.error}/>
      {state.stage === 3 && <div className="row"><p>{Object.keys(control.selected).length} / 10조 확정</p><button disabled={action.pending || state.paused} onClick={()=>action.run('extendSelection')}>선택 시간 1분 연장</button></div>}
      {state.stage >= 3 && <details><summary>본게임 조별 확정 정답 확인</summary><ul className="roster">{teams.map(team=><li key={team}><b>{teamLabel(team)}</b><span>{control.selected[team]?.ko || '미확정'}</span></li>)}</ul></details>}
    </Panel>
    {state.stage < 3 && <ProjectedRoster roster={roster} readyTeams={state.readyTeams ?? []}/>}
    <SimilarityGuide/>
    {state.stage === 5 ? <Result state={state}/> : <Arena state={state} now={now} answer={live?.answer}/>}
    {state.stage === 4 && round && live && <SubmissionOverview round={round} live={live}/>}

    <Panel title="접속 현황"><div className="team-grid">{teams.map(team=>{
      const people = roster.filter(m=>m.team===team)
      return <details key={team}><summary>{teamLabel(team)} · {people.filter(m=>now-(m.seen||0)<70000).length}/{people.length}명</summary>
        <ul className="roster">{people.map(m=><li key={m.id}><span>{m.name} {m.uid && control.leaders[team]===m.uid && <small>조장</small>}</span>
          <div className="row">{m.uid && <button disabled={action.pending} onClick={()=>action.run('leader',{student:m.id})}>조장 지정</button>}<button disabled={action.pending || !m.uid} title={!m.uid ? '아직 접속하지 않은 학생입니다.' : undefined} onClick={()=>action.run('resetMember',{student:m.id})}>접속 초기화</button></div></li>)}</ul></details>
    })}</div></Panel>
  </div><aside className="stack">
    <Shares id={id} open={state.stage < 5 && !state.pairedRehearsal}/>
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
        <label>용어집 CSV 또는 JSON<input type="file" accept=".json,.csv" onChange={e=>setFile(e.target.files?.[0] || null)}/></label>
        <div className="row"><button disabled={!file || action.pending} onClick={()=>importFile('vocab')}>용어집 교체</button>
        <button disabled={action.pending} onClick={async()=>{const out=await action.run<{words: unknown}>('vocab');if(out) download('materials-vocabulary.json',JSON.stringify(out.words,null,2),'application/json')}}>현재 용어집 받기</button></div>
      </details>}
      <p className="online" role="status">{message}</p>
      <div className="row" role="group" aria-label="결과 내보내기">
        <button disabled={action.pending} onClick={()=>exportResults('csv')}>CSV 내보내기</button>
        <button disabled={action.pending} onClick={()=>exportResults('json')}>JSON 내보내기</button>
      </div>
      <details><summary>세션 초기화 · 삭제</summary>
        <div className="row"><button disabled={action.pending} onClick={()=>{if(confirm('점수와 라운드를 초기화할까요?')) void action.run('reset')}}>게임 초기화</button>
        <button className="danger" disabled={action.pending} onClick={async()=>{if(confirm('이 세션의 명단과 결과를 영구 삭제할까요?')){const done=await action.run('delete');if(done)location.hash=href('display','')}}}>세션 삭제</button></div>
      </details>
    </Panel>
  </aside></div>
}

type SoloGame = {round: Round | null; scores: Scores; candidates: string[]; finished: boolean; answer?: string; guesses?: Guess[]}

function Solo({now, uid, projector = false}: {now: number; uid: string; projector?: boolean}) {
  const [game, setGame] = useState<SoloGame>()
  const [loadError, setLoadError] = useState('')
  const [word, setWord] = useState('')
  const action = useAction('')
  const version = useRef(0)
  const round = game?.round
  const expired = !!round && !round.closed && !round.awaitingNext && now >= round.deadline

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const revision = version.current
      try {
        if (revision % 2) return
        const result = await invoke<SoloGame>(projector ? 'soloProjector' : 'soloState', {id: uid})
        if (active && version.current === revision) {
          setGame(result)
          setLoadError('')
          if (projector && localStorage.getItem('matsci-last-solo-projector') !== uid)
            localStorage.setItem('matsci-last-solo-projector', uid)
        }
      } catch (error) {
        if (active) setLoadError(optionalMessage(error))
      } finally {
        if (active) timer = setTimeout(refresh, 2000)
      }
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [projector, uid])

  async function send(command: string, submittedWord?: string) {
    if (version.current % 2) return
    version.current++
    const result = await action.run<SoloGame>(command, {id: uid, round: round?.key, attempt: round?.attempt, word: submittedWord})
    version.current++
    if (!result) return
    setGame(result)
    setWord('')
  }

  useEffect(() => {
    if (!projector && expired) void send('soloTick')
  }, [expired, round?.key, round?.attempt, round?.phase, projector])

  if (!game) return <><Notice message={loadError}/>{loadError ? <a href={href(projector ? 'display' : '', '')}>{projector ? '수업 열기' : '학생 로그인'}</a> : <p role="status">본게임에 연결하는 중입니다.</p>}</>
  const host = round?.host === '0'
  const hints = round?.phase === 'hint'
  return <div className="columns"><div className="stack">
    <Panel title="본게임 · 0조">
      <p>성효경 · 상대는 가상 1~10조입니다.</p>
      {!projector && <a className="button" href={projectorHref(uid, true)} target="_blank" rel="noreferrer">0조 전광판 열기</a>}
      {game.finished ? <p role="status">모든 조의 출제가 끝났습니다.</p> : !round ? <>
        <p>{projector ? '0조가 출제 단어를 고르고 있습니다.' : '0조가 먼저 출제합니다. 정답으로 쓸 단어를 선택하세요.'}</p>
        <div className="row">{game.candidates.map(candidate => <button key={candidate} disabled={action.pending}
          onClick={() => void send('soloChoose', candidate)}>{candidate}</button>)}</div>
      </> : <>
        <p>{round.number} / 11번째 출제 · {teamLabel(round.host)}</p>
        {game.answer && <p>{host && !projector ? '0조 출제 정답' : '공개 정답'} <strong>{game.answer}</strong></p>}
        {round.closed ? <>
          <p role="status">{round.solved.length ? `${round.solved.map(teamLabel).join(', ')} 정답` : '맞힌 조가 없습니다.'}</p>
          {!projector && <button className="primary" disabled={action.pending} onClick={() => void send('soloNext')}>{round.number === 11 ? '결과 보기' : '다음 조 출제'}</button>}
        </> : round.awaitingNext ? <>
          <p role="status">{round.attempt}차에서 맞힌 조가 없습니다.</p>
          <button className="primary" disabled={action.pending}
            onClick={() => void send(projector ? 'soloProjectorNextAttempt' : host ? 'soloBots' : 'soloNextAttempt')}>
            {(round.attempt ?? 1) + 1}차 {host && !projector ? '가상 조 답안 받기' : '추리 시작'}
          </button>
        </> : <>
          <p>{hints ? '힌트 제시' : `${round.attempt}차 추리`} · {Math.max(0, Math.ceil((round.deadline - now) / 1000))}초 남음</p>
          {!projector && (host && !hints
            ? <button className="primary" disabled={action.pending} onClick={() => void send('soloBots')}>{round.attempt}차 가상 조 답안 받기</button>
            : <form className="row" onSubmit={event => {event.preventDefault(); void send('soloWord', word)}}>
              <label>{hints ? '힌트' : '답안'}<input required maxLength={80} value={word} onChange={event => setWord(event.target.value)}/></label>
              <button className="primary" disabled={action.pending || !word.trim() || expired}>제출</button>
            </form>)}
        </>}
        {!!game.guesses?.length && <section>
          <h3>조별 제출 단어</h3>
          {[1, 2, 3].map(attempt => {
            const guesses = game.guesses?.filter(guess => guess.attempt === attempt) ?? []
            if (!guesses.length) return null
            const latestAttempt = game.guesses?.at(-1)?.attempt
            return <details key={attempt} open={attempt === latestAttempt || undefined}>
              <summary>{attempt}차 제출 결과 · {guesses.some(guess => guess.correct) ? '정답 조 있음' : '맞힌 조 없음'}</summary>
              <ul className="roster">{guesses.map(guess => <li key={guess.team}>
                <b>{teamLabel(guess.team)}</b><span>{guess.guess} · {guess.correct ? '정답' : '오답'}</span>
              </li>)}</ul>
            </details>
          })}
        </section>}
        <h3>공개 힌트</h3>
        {round.hints.map(hint => <Meter key={hint.word} {...hint}/>)}
        {!expired && <HintRetryNotice round={round}/>}
        {round.automaticHint && <p role="status">자동 힌트 · {round.automaticHint}</p>}
      </>}
      <Notice message={loadError || action.error}/>
    </Panel>
    {!projector && <SimilarityGuide/>}
    {!projector && !game.finished && <Dictionary/>}
  </div><aside className="stack">
    <Panel title="조별 점수"><ul className="roster">
      {Object.entries(game.scores).sort((a,b) => b[1].points - a[1].points || Number(a[0]) - Number(b[0]))
        .map(([team, score]) => <li key={team}><b>{teamLabel(team)}</b><span>{score.points}점</span></li>)}
    </ul></Panel>
    {!projector && <div className="row"><button disabled={action.pending} onClick={() => {
      if (confirm('현재 0조 게임을 초기화하고 다시 시작할까요?')) void send('soloRestart')
    }}>다시 시작</button><button onClick={async () => {await signOut(auth); location.hash = href('', '')}}>로그아웃</button></div>}
  </aside></div>
}

function App() {
  const {mode: routeMode,id: explicitId} = useRoute()
  const mode = routeMode === 'practice' ? '' : routeMode === 'admin' ? 'display' : routeMode
  const projector = mode === 'display' || mode === 'solo-display'
  const [entryId, setEntryId] = useState('')
  const [entryStatus, setEntryStatus] = useState<'loading' | 'waiting' | 'error'>('loading')
  const needsEntry = !mode && !explicitId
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
  const snapshot = useDoc<State>(id && mode !== 'solo-display' ? `sessions/${id}` : '')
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
    if (!identity?.user || !round || round.closed || round.awaitingNext || state?.paused || now < round.deadline) return
    void invoke('tick',{id}).catch(()=>undefined)
  }, [identity?.user, id, round?.key, round?.closed, round?.awaitingNext, state?.paused, !!round && now >= round.deadline])
  let content
  if (!configured) content = <Notice message="Firebase 연결 설정이 필요합니다. 교수자에게 문의하세요."/>
  else if (mode === 'solo') content = identity?.user ? <Solo now={now} uid={identity.user.uid} key={identity.user.uid}/> :
    identity ? <a href={href('', '')}>학생 로그인</a> : <p role="status">로그인 상태를 확인하고 있습니다.</p>
  else if (projector && !macAdmin && !emulated) content = <Panel title="프로젝터 연결">
    <p>수업용 맥에서 프로젝터를 열고 암호 5자리를 입력하세요.</p>
    <a className="button primary" href={projectorHref(explicitId, mode === 'solo-display')}>맥에서 프로젝터 열기</a>
  </Panel>
  else if (projector && !identity) content = <p role="status">로그인 상태를 확인하고 있습니다.</p>
  else if (projector && !identity?.admin) content = <AdminAuth user={identity?.user || null}/>
  else if (mode === 'solo-display') content = explicitId ? <Solo now={now} uid={explicitId} key={`projector:${explicitId}`} projector/> :
    <Notice message="학생 화면에서 0조 전광판 열기를 누르세요."/>
  else if (!id && mode === 'display') content = <AdminHome id={id}/>
  else if (needsEntry && (!id || snapshot && !state)) content = <>
    <EntryHero/>
    <p role="status">{entryStatus === 'loading' ? '수업에 연결하는 중입니다.'
      : entryStatus === 'error' ? '수업 서버에 다시 연결하는 중입니다.'
      : '실전 수업이 연결되면 입장할 수 있습니다. 테스트 계정으로는 0조 본게임에 입장할 수 있습니다.'}</p>
    <Join id="" demo={false}/>
    <RulesGuide/>
  </>
  else if (!id) content = <Notice message="학생 입장 또는 프로젝터 메뉴를 선택하세요."/>
  else if (!snapshot) content = <p role="status">세션에 연결하는 중입니다.</p>
  else if (!state) content = <Notice message={snapshot.error ? '세션 연결을 확인하세요.' : '세션을 찾을 수 없습니다. 접속 링크를 다시 확인하세요.'}/>
  else if (mode === 'display') content = <Admin state={state} id={id} now={now} key={id}/>
  else if (!identity) content = <p role="status">참가 상태를 확인하는 중입니다.</p>
  else content = <Student id={id} state={state} user={identity.user} now={now} key={id}/>
  const currentProjectorHref = mode === 'solo' && identity?.user
    ? projectorHref(identity.user.uid, true)
    : projectorHref(state && !projector ? id : '')
  return <div className={projector ? 'app projector' : 'app'}>
    <header className="header"><a className="brand" href={projector ? href('display', '') : href('', mode === 'solo' ? '' : id)}><span className="mark" aria-hidden="true">M</span><span>MATSCI<span className="accent"> / </span>HIDDEN WORD</span></a>
      <nav aria-label="게임 화면">
        {projector && identity?.admin ? <><a href={href('display','')}>수업 열기 · 전광판</a><button onClick={()=>void signOut(auth)}>로그아웃</button></>
          : <><a href={href('','')}>학생 입장</a><a href={currentProjectorHref}>프로젝터</a></>}
      </nav></header>
    <main className={!id ? 'stack entrance' : 'stack'}>{content}</main>
  </div>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>)
