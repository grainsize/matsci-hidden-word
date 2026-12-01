import { useEffect, useState } from 'react'
import source from '../functions/vocabulary.txt?raw'
import supplement from '../functions/dictionary-supplement.json'

const compact = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '')
const searchText = (value: string) => compact(value).toLowerCase()
const alphabet = new Intl.Collator('ko')
const initials = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ']

function initialOf(name: string) {
  const syllable = name.charCodeAt(0) - 0xAC00
  return syllable >= 0 && syllable < 11172 ? initials[Math.floor(syllable / 588)] : '기타'
}
type Term = { name: string; initial: string; field: string; definition: string; aliases: string[]; search: string }

function entry(name: string, field: string, definition: string, aliases: string[], english = ''): Term {
  const displayName = compact(name)
  return {
    name: displayName,
    initial: initialOf(displayName),
    field,
    definition,
    aliases: [...new Set(aliases.map(compact).filter(alias => /^[가-힣]+$/u.test(alias) && alias !== displayName))],
    search: [name, ...aliases, english].map(searchText).join(' '),
  }
}

const terms: Term[] = []
let field = ''
for (const line of source.trim().split('\n')) {
  if (line.startsWith('# ')) {
    field = line.slice(2)
  } else if (line.trim()) {
    const [name, english, aliases, definition] = line.split('|')
    terms.push(entry(name, field, definition, aliases.split(','), english))
  }
}
const fields = [...new Set(terms.map(term => term.field))]
for (const [name, group, aliases, definition] of supplement as [string, string, string[], string][]) {
  terms.push(entry(name, group, definition, aliases))
}
terms.sort((a, b) => alphabet.compare(a.name, b.name))
const index = ['전체', ...initials, ...(terms.some(term => term.initial === '기타') ? ['기타'] : [])]

export function Dictionary({initiallyOpen = false, tutorial = false}: {initiallyOpen?: boolean; tutorial?: boolean}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [initial, setInitial] = useState('전체')
  const [visible, setVisible] = useState(16)
  const normalized = searchText(query)
  const matches = terms.filter(term => (initial === '전체' || term.initial === initial) && (!category || term.field === category) &&
    (!normalized || term.search.includes(normalized)))
  return <details className="dictionary" open={initiallyOpen || undefined}>
    <summary>재료용어사전 <span className="tag">{terms.length.toLocaleString('ko-KR')}개</span></summary>
    <p className="muted">{tutorial ? '연습에서 입력한 단어를 찾아 정의와 다른 표기를 확인하세요. 나사전위를 검색하면 나선전위를 찾을 수 있습니다.' : '힌트나 떠오른 용어를 검색하고, 찾은 후보를 조원에게 말로 공유하세요.'}</p>
    <div className="formgrid">
      <label>용어 또는 별칭
        <input type="search" value={query} onChange={event => {setQuery(event.target.value); setVisible(16)}}
          autoComplete="off" placeholder="검색할 한글 또는 영어 용어"/>
      </label>
      <label>분야<select value={category} onChange={event => {setCategory(event.target.value); setVisible(16)}}>
        <option value="">전체 분야</option>
        {fields.map(label => <option key={label}>{label}</option>)}
      </select></label>
    </div>
    <div className="dictionary-index" role="group" aria-label="초성 인덱스">
      {index.map(label => <button type="button" key={label} aria-pressed={initial === label}
        onClick={() => {setInitial(label); setVisible(16)}}>{label}</button>)}
    </div>
    <p className="muted" role="status">{matches.length ? `${matches.length}개 용어` : '검색 결과가 없습니다.'}</p>
    <ul className="dictionary-entries">
      {matches.slice(0, visible).map(term => <li key={term.name}>
        <div className="between"><strong>{term.name}</strong><small>{term.field}</small></div>
        {!!term.aliases.length && <p className="muted">다른 표기 · {term.aliases.join(' · ')}</p>}
        <p>{term.definition}</p>
      </li>)}
    </ul>
    {visible < matches.length && <button type="button" onClick={() => setVisible(previous => previous + 16)}>더 보기</button>}
  </details>
}

export function DictionaryRule({active, leader}: {active: boolean; leader: boolean}) {
  const [returned, setReturned] = useState(false)
  useEffect(() => {
    if (!active) return
    let left = document.visibilityState === 'hidden'
    function visibilityChanged() {
      if (document.visibilityState === 'hidden') left = true
      else if (left) {
        left = false
        setReturned(true)
      }
    }
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => document.removeEventListener('visibilitychange', visibilityChanged)
  }, [active])
  if (!active) return null
  return <section className="dictionary-rule" aria-label="수업 중 기기 사용 규칙">
    <strong>{leader ? '조장 · 힌트와 답 제출' : '조원 · 사전 검색'}</strong>
    <p>이 화면의 재료용어사전만 사용하세요. 추리 중에는 다른 탭, 외부 검색, AI 및 유사도 도구를 사용하지 않습니다.</p>
    {returned && <div className="status-callout" role="status">
      <p>게임 화면으로 돌아왔습니다. 후보를 찾을 때는 아래 재료용어사전을 사용하세요.</p>
      <button type="button" onClick={() => setReturned(false)}>확인</button>
    </div>}
  </section>
}
