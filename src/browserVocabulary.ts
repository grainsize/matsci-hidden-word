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

function semanticScore(a: string, b: string) {
  const left = vectors.get(a)
  const right = vectors.get(b)
  if (!left || !right) return 0
  const dot = left.data.reduce((sum, value, index) => sum + value * right.data[index], 0)
  const cosine = dot / (left.magnitude * right.magnitude)
  return Math.round(Math.max(0, Math.min(64, (cosine - 0.72) / 0.22 * 64)) * 10) / 10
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

export function browserAutomaticHint(answer: string) {
  const entry = words.get(normalize(answer))
  if (entry && [entry.name, entry.english, ...entry.aliases].every(label => !normalize(entry.definition).includes(normalize(label)))) return entry.definition
  return `정답은 띄어쓰기를 빼고 ${normalize(answer).length}글자입니다.`
}


export function browserBotHint(answer: string) {
  for (const entry of entries) {
    const score = browserHintSimilarity(answer, entry.name)
    if (score >= 65 && score < 100) return {word: entry.name.replace(/\s+/gu, ''), score}
  }
}
