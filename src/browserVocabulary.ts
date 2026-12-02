import source from '../functions/vocabulary.txt?raw'
import pool from '../functions/answer-pool.txt?raw'
import relations from '../functions/concept-relations.txt?raw'
import hierarchy from '../functions/concept-hierarchy.txt?raw'
import groups from '../functions/concept-groups.txt?raw'
import practice from '../functions/practice-examples.json'

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
const entries = source.split('\n').filter(line => line && !line.startsWith('#')).map(line => {
  const [name, english, aliases = '', definition = '', , related = ''] = line.split('|')
  return {name, english, aliases: aliases.split(',').filter(Boolean), definition, related: related.split(',').filter(Boolean)}
})
const words = new Map(entries.flatMap(entry => [entry.name, entry.english, ...entry.aliases].map(label => [normalize(label), entry] as const)))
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
  ['시효', '석출', 86], ['시효', '과시효', 89], ['시효', '석출강화', 82],
  ['가공경화', '가공경화율', 97], ['석출상', '석출', 90],
  ['결정립미세화', '강도', 78], ['결정립미세화', '항복강도', 88],
].map(([a, b, score]) => [key(canonical(String(a)), canonical(String(b))), Number(score)]))
const practiceSet = new Set([...practice, '전위', '슬립', '확산', '공공', '결정립계', '석출물', '석출상'].map(canonical))
export const answerPool = pool.trim().split(/[|\n]/u).filter(word => !practiceSet.has(canonical(word)))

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
  return sameGroup.some(group => group.includes(a) && group.includes(b)) ? 58 : 0
}

export function browserAutomaticHint(answer: string) {
  const entry = words.get(normalize(answer))
  if (entry && [entry.name, entry.english, ...entry.aliases].every(label => !normalize(entry.definition).includes(normalize(label)))) return entry.definition
  return `정답은 띄어쓰기를 빼고 ${normalize(answer).length}글자입니다.`
}
