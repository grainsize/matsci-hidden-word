import source from '../functions/vocabulary.txt?raw'
import pool from '../functions/answer-pool.txt?raw'
import relations from '../functions/concept-relations.txt?raw'
import hintSource from '../functions/hint-relations.txt?raw'
import hierarchy from '../functions/concept-hierarchy.txt?raw'
import groups from '../functions/concept-groups.txt?raw'
import practice from '../functions/practice-examples.json'
import supplement from '../functions/dictionary-supplement.json'
import foundations from './similarity-foundations.json'
import vectorData from './browser-vectors.json'

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
const entries = source.split('\n').filter(line => line && !line.startsWith('#')).map(line => {
  const [name, english, aliases = '', definition = '', , related = ''] = line.split('|')
  return {name, english, aliases: aliases.split(',').filter(Boolean), definition, related: related.split(',').filter(Boolean)}
})
const vocabulary = [
  ...foundations.map(([name, english, definition]) => ({name, english, definition, aliases: [], related: []})),
  ...supplement.map(row => {
    const [name, , aliases, definition] = row as [string, string, string[], string]
    return {name, english: '', aliases, definition, related: []}
  }),
  ...entries
]
const words = new Map(vocabulary.flatMap(entry => [entry.name, entry.english, ...entry.aliases].filter(Boolean).map(label => [normalize(label), entry] as const)))
export function isBrowserWord(value: string) {
  const text = value.normalize('NFKC').trim()
  if (!text || /[\p{Cc}\p{Cf}]/u.test(text)) return false
  if (words.has(normalize(text))) return true
  return /[\p{L}]/u.test(text) &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[-‐‑'’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*$/u.test(text)
}

export const wordInputMessage = '단어 하나를 입력하세요. 사전에 등록된 용어는 원래 표기로 입력할 수 있습니다.'

const canonical = (value: string) => {
  const word = words.get(normalize(value))?.name ?? value
  return normalize(['석출물', '석출상'].includes(word) ? '석출상' : word)
}
const rows = (raw: string) => raw.trim().split(/\r?\n/u).map(line => line.split('|').map(canonical))
const key = (a: string, b: string) => [a, b].sort().join('|')
const pairs = new Set(rows(relations).flatMap(([base, ...neighbors]) => neighbors.map(word => key(base, word))))
const parents = rows(hierarchy)
const sameGroup = rows(groups)
const curated = new Map([
  ['시효', '시효경화', 91], ['시효', '인공시효', 90], ['시효', '자연시효', 88],
  ['시효', '용체화처리', 75], ['시효', '과포화고용체', 77], ['시효', '경화', 61], ['시효', '열처리', 63],
  ['결정립미세화', '홀페치관계', 92],
  ['시효', '석출', 86], ['시효', '과시효', 89], ['시효', '석출강화', 82],
  ['가공경화', '가공경화율', 97], ['석출상', '석출', 90],
  // Loading modes relate to measurements without naming the measured property.
  ['항복강도', '인장', 62], ['인장강도', '인장', 64], ['연신율', '인장', 60],
  ['압축강도', '압축', 64], ['전단강도', '전단', 64],
  ['결정립미세화', '강도', 78], ['결정립미세화', '항복강도', 88],
].map(([a, b, score]) => [key(canonical(String(a)), canonical(String(b))), Number(score)]))
const practiceSet = new Set([...practice, '전위', '슬립', '확산', '공공', '결정립계', '석출물', '석출상'].map(canonical))
export const answerPool = [...new Map(pool.trim().split(/[|\n]/u)
  .map(word => word.replace(/\s+/gu, ''))
  .filter(word => word && !practiceSet.has(canonical(word)))
  .map(word => [canonical(word), word])).values()]

const neighbors = new Map<string, Set<string>>()
for (const pair of [...pairs, ...entries.flatMap(entry => entry.related.map(term => key(canonical(entry.name), canonical(term))))]) {
  const [left, right] = pair.split('|')
  for (const [a, b] of [[left, right], [right, left]]) {
    const terms = neighbors.get(a) ?? new Set<string>()
    terms.add(b)
    neighbors.set(a, terms)
  }
}

const vectors = new Map(vectorData.map(([name, encoded]) => {
  const data = Int8Array.from(atob(encoded), byte => byte.charCodeAt(0))
  const magnitude = Math.sqrt(data.reduce((sum, value) => sum + value ** 2, 0))
  return [canonical(name), {data, magnitude}] as const
}))

type SemanticVector = {data: Int8Array | Float32Array; magnitude: number}

function compareVectors(left: SemanticVector, right: SemanticVector) {
  let dot = 0
  for (let index = 0; index < left.data.length; index++) dot += left.data[index] * right.data[index]
  const cosine = dot / (left.magnitude * right.magnitude)
  return Math.round(Math.max(0, Math.min(64, (cosine - 0.72) / 0.22 * 64)) * 10) / 10
}

function semanticScore(a: string, b: string) {
  const left = vectors.get(a)
  const right = vectors.get(b)
  return left && right ? compareVectors(left, right) : 0
}

const inputVectors = new Map<string, Promise<SemanticVector>>()

async function getInputVector(text: string): Promise<SemanticVector> {
  const stored = vectors.get(canonical(text))
  if (stored) return stored
  const input = text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
  const existing = inputVectors.get(input)
  if (existing) return existing
  const pending = import('./browserSemanticModel').then(async ({embedText}) => {
    const data = await embedText(input)
    const magnitude = Math.sqrt(data.reduce((sum, value) => sum + value ** 2, 0))
    if (data.length !== 384 || !Number.isFinite(magnitude) || !magnitude) throw Error('모델 벡터 오류')
    return {data, magnitude}
  }).catch(error => {
    inputVectors.delete(input)
    throw error
  })
  if (inputVectors.size >= 128) inputVectors.delete(inputVectors.keys().next().value!)
  inputVectors.set(input, pending)
  return pending
}

function descriptionScore(left: string, right: string) {
  const description = words.get(normalize(left))?.definition
  const term = normalize(right)
  if (description && term.length >= 2 && normalize(description).includes(term)) return 45
  return 0
}

export function browserSimilarity(left: string, right: string) {
  const a = canonical(left)
  const b = canonical(right)
  if (a === b) return 100
  const reviewed = curated.get(key(a, b))
  if (reviewed !== undefined) return reviewed
  for (const [child, ancestor] of [[a, b], [b, a]]) {
    let level = [child]
    for (const score of [79, 68, 60]) {
      level = parents.filter(([, ...children]) => children.some(term => level.includes(term))).map(([parent]) => parent)
      if (level.includes(ancestor)) return score
    }
    if (ancestor.length >= 2 && child.startsWith(ancestor) && /^(?:율|률|속도|계수|지수)$/u.test(child.slice(ancestor.length))) return 90
  }
  if ([left, right].some((word, index) => words.get(normalize(word))?.related.some(term => canonical(term) === (index ? a : b)))) return 86
  if (pairs.has(key(a, b))) return 78
  const groupScore = sameGroup.some(group => group.includes(a) && group.includes(b)) ? 58 : 0
  const indirect = [...(neighbors.get(a) ?? [])].some(term => neighbors.get(b)?.has(term)) ? 48 : 0
  return Math.max(groupScore, indirect, semanticScore(a, b), descriptionScore(left, right), descriptionScore(right, left))
}

// Directed relationships are used for clues. Answer scoring remains symmetric.
const hintRelations = new Map(rows(hintSource).map(([answer, ...clues]) => [answer, new Set(clues)]))

export function browserRelatedClues(answer: string) {
  return [...(hintRelations.get(canonical(answer)) ?? [])]
    .map(word => ({word, score: browserHintSimilarity(answer, word)}))
    .filter(clue => clue.score >= 65 && clue.score < 100)
    .sort((a, b) => b.score - a.score)
}

export function browserHintSimilarity(answer: string, clue: string) {
  const score = browserSimilarity(answer, clue)
  return hintRelations.get(canonical(answer))?.has(canonical(clue)) ? Math.max(72, score) : score
}

export async function evaluateBrowserHint(answer: string, clue: string) {
  if (!isBrowserWord(clue)) throw Error(wordInputMessage)
  const score = browserHintSimilarity(answer, clue)
  if (score >= 65 || (vectors.has(canonical(answer)) && vectors.has(canonical(clue)))) return score

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const [left, right] = await Promise.race([
      Promise.all([getInputVector(answer), getInputVector(clue)]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('모델 응답 시간 초과')), 45000)
      })
    ])
    return Math.max(score, compareVectors(left, right))
  } catch {
    throw Error('새 단어의 유사도를 계산할 모델을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.')
  } finally {
    clearTimeout(timer)
  }
}

export function browserBotHint(answer: string, used: string[] = []) {
  const excluded = new Set(used.map(canonical))
  const mapped = browserRelatedClues(answer).filter(clue => !excluded.has(canonical(clue.word)))
  const target = canonical(answer)
  const independent = mapped.find(clue => !canonical(clue.word).includes(target) && !target.includes(canonical(clue.word)))
  if (independent || mapped.length) return independent ?? mapped[0]

  for (const entry of entries) {
    if (excluded.has(canonical(entry.name))) continue
    const score = browserHintSimilarity(answer, entry.name)
    if (score >= 65 && score < 100) return {word: entry.name.replace(/\s+/gu, ''), score}
  }
}
