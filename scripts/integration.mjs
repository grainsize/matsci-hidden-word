import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const host = process.env.MATSCI_EMULATOR_HOST || '127.0.0.1'
const commandUrl = process.env.MATSCI_COMMAND_URL || `http://${host}:5001/demo-matsci/asia-northeast3/command`
const authUrl = `http://${host}:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`
const dbUrl = `http://${host}:8080/v1/projects/demo-matsci/databases/(default)/documents`
const response = (url, token, data) => fetch(url, {headers: {
  ...(token ? {Authorization: `Bearer ${token}`} : {}),
  ...(data ? {'Content-Type':'application/json'} : {})
}, ...(data ? {method:'POST',body:JSON.stringify(data)} : {})})

async function user() {
  const login = await (await response(authUrl,null,{returnSecureToken:true})).json()
  assert(login.idToken, JSON.stringify(login))
  return login
}
async function call(token, action, data = {}, failure) {
  const r = await response(commandUrl, token, {data:{action,...data}})
  const outcome = await r.json()
  if (failure) {
    assert.equal(outcome.error?.status, failure, `${action}: ${JSON.stringify(outcome)}`)
    return
  }
  assert(r.ok, `${action}: ${JSON.stringify(outcome)}`)
  return outcome.result
}
async function read(path, token, allowed = true) {
  const r = await response(`${dbUrl}/${path}`,token)
  assert.equal(r.status,allowed ? 200 : 403,path)
  return r.json()
}
function unmarshal(node) {
  const [kind,value] = Object.entries(node)[0]
  if (kind === 'mapValue') return Object.fromEntries(Object.entries(value.fields || {}).map(([key,v])=>[key,unmarshal(v)]))
  if (kind === 'arrayValue') return (value.values || []).map(unmarshal)
  if (kind === 'integerValue') return Number(value)
  return value
}
const doc = ({fields}) => unmarshal({mapValue:{fields}})
const adminAccount = await user()
await call(adminAccount.idToken,'demoAdmin')
const refreshed = await response(`http://${host}:9099/securetoken.googleapis.com/v1/token?key=demo`,null,
  {grant_type:'refresh_token',refresh_token:adminAccount.refreshToken})
const adminToken = (await refreshed.json()).id_token
assert(adminToken,'refresh admin token')
const demoStudentName = '연습참가자'
const {id} = await call(adminToken,'create',{demo:true,demoStudentName})
const publicPath = `sessions/${id}`
const admin = (action, input = {}, error) => call(adminToken,action,{id,...input},error)
const callStudent = (student, action, input = {}, error) => call(student.idToken,action,{id,...input},error)
const publicState = async () => doc(await read(publicPath))
const room = async (team, token) => doc(await read(`${publicPath}/teams/${team}`,token))
const stage = (stage, word) => admin('stage',{stage,word})
const groups = Array.from({length: process.env.MATSCI_ABSENT_TEAM ? 9 : 10}, (_, i) => String(i + 1))
const formerTestUser = await user()
await callStudent(formerTestUser,'join',{name:'성효경', studentNumber:'11111111'},'PERMISSION_DENIED')
const leaders = Object.fromEntries(await Promise.all(groups.map(async team => {
  const leader = await user()
  await callStudent(leader,'join',{name:team === '1' ? demoStudentName : `테스트 ${team}-1`})
  return [team,leader]
})))
const students = process.env.MATSCI_SKIP_LOAD ? [] : await Promise.all(groups.flatMap(team => Array.from(
  {length:Number(team)<8 ? 6 : 5},(_,i)=>({team,name:`테스트 ${team}-${i+2}`})
)).map(async data => ({...data,...await user()})))
const start = Date.now()
const joined = await Promise.allSettled(students.map(async student => {
  await callStudent(student,'join',{name:student.name})
  return student
}))
const failed = joined.filter(result => result.status === 'rejected')
assert.equal(failed.length,0,failed.slice(0,4).map(entry=>entry.reason.message).join('\n'))
console.log(`${groups.length + students.length} students joined, extra burst completed in ${Date.now()-start} ms`)
const personal = await callStudent(await user(),'personalPractice',{base:'나선 전위',word:'칼날전위'})
assert(Number.isFinite(personal.score) && personal.score > 0 && personal.score < 100)
assert.equal((await publicState()).stage, 0)
assert.equal((await room('1',leaders['1'].idToken)).roster.filter(student=>student.uid).length,process.env.MATSCI_SKIP_LOAD ? 1 : 7)
await read(`${publicPath}/teams/2`, leaders['1'].idToken, false)
await read(`${publicPath}/teams`, leaders['1'].idToken, false)
assert.equal((await read(`${publicPath}/teams`, adminToken)).documents.length, 10)
await read(`${publicPath}/private/control`, leaders['1'].idToken, false)
await read(`${publicPath}/private/roster`, null, false)
await callStudent(leaders['1'],'stage',{stage:1},'PERMISSION_DENIED')
await callStudent(leaders['1'],'publishEntry',{},'PERMISSION_DENIED')
await callStudent(await user(),'ready',{ready:true},'PERMISSION_DENIED')
await Promise.all(['1','2'].map(team => callStudent(leaders[team],'ready',{ready:true})))
assert.deepEqual((await publicState()).readyTeams.slice().sort(),['1','2'])
await callStudent(leaders['1'],'ready',{ready:false})
assert.deepEqual((await publicState()).readyTeams,['2'])
await admin('publishEntry')
assert.deepEqual(await call(null,'studentEntry'),{id})
const lobbyPractice = await callStudent(leaders['7'],'practice',{base:'나선전위',word:'칼날전위'})
assert.equal(lobbyPractice.score,personal.score)
assert.equal((await publicState()).stage,0)
assert((await room('1',leaders['1'].idToken)).roster.some(student=>student.name===demoStudentName && student.uid===leaders['1'].localId))
await callStudent(await user(),'join',{name:demoStudentName},'PERMISSION_DENIED')
// Give the randomly selected answers a deterministic qualifying clue for the transition check.
const {words} = await admin('vocab')
await admin('vocab',{words:words.map(word=>word.eligible && !word.related.includes('전위')
  ? {...word,related:[...word.related,'전위']} : word)})
let round
const guess = (team, word, failure) => callStudent(leaders[team],'guess',{round:round.key,attempt:round.attempt,word,requestId:randomUUID()},failure)
await stage(1)
assert.equal((await publicState()).stage,1)
assert.equal((await callStudent(leaders['6'],'practice',{base:'전위',word:'Dislocation'})).score,100)
await stage(3)
await callStudent(leaders['1'],'backStage',{stage:3},'PERMISSION_DENIED')
await admin('backStage',{stage:3})
assert.equal((await publicState()).stage,1)
assert(!('candidates' in await room('1',leaders['1'].idToken)))
await stage(3)
const selected = {}
const allWords = new Set()
for (const team of groups) {
  const owned = await room(team,leaders[team].idToken)
  assert.equal(owned.candidates.length,4)
  for (const word of owned.candidates) allWords.add(word.id)
  const choice = owned.candidates[0]
  selected[team] = choice.ko
  await callStudent(leaders[team],'vote',{word:choice.id})
  await callStudent(leaders[team],'choose',{word:choice.id})
}
assert.equal(allWords.size, groups.length * 4)
const settingsDoc = await read(`${publicPath}/private/control`,adminToken)
await admin('settings',{rules: {...doc(settingsDoc).rules, maxHints: 3, stop: 70}})
const rules = doc(await read(`${publicPath}/private/control`,adminToken)).rules
assert.equal(rules.stop, 65)
await stage(4)
const canceledRound = (await publicState()).round.key
await admin('backStage',{stage:4})
assert.equal((await publicState()).stage,3)
assert.equal((await publicState()).round,null)
await admin('backStage',{stage:4},'FAILED_PRECONDITION')
for (const team of groups) {
  const owned = await room(team,leaders[team].idToken)
  assert.equal(owned.candidates.length,4)
  assert(!owned.selected)
  assert.equal(owned.leader,leaders[team].localId)
  await callStudent(leaders[team],'choose',{word:owned.candidates[0].id})
}
await stage(4)
assert.notEqual((await publicState()).round.key,canceledRound)
assert.equal((await publicState()).totalRounds, groups.length)
assert.deepEqual((await publicState()).participatingTeams, groups)
let spectator
if (process.env.MATSCI_ABSENT_TEAM) {
  spectator = await user()
  await callStudent(spectator, 'join', {name:'테스트 10-1'})
}
await callStudent(leaders['5'],'personalPractice',{base:'나선전위',word:'칼날전위'},'FAILED_PRECONDITION')
await callStudent(leaders['5'],'practice',{base:'전위',word:'슬립'},'PERMISSION_DENIED')
assert.equal((await publicState()).gameMode, 'main')
assert(Object.values((await publicState()).scores).every(score => score.points === 0))
await admin('startMain', {}, 'FAILED_PRECONDITION')
const mainHosts = []
for (let number=1;number<=3;number++) {
  round = (await publicState()).round
  const host = round.host
  mainHosts.push(host)
  assert.equal(round.number,number)
  assert.equal(doc(await read(`${publicPath}/private/live`, adminToken)).answer, selected[host])
  assert(!('answer' in round))
  assert(!JSON.stringify(round).includes(selected[host]))
  const others = groups.filter(team=>team!==host)
  await callStudent(leaders[others[0]],'guess',{round:round.key,attempt:1,word:selected[host],requestId:randomUUID()},'FAILED_PRECONDITION')
  if (number === 2) {
    await admin('pause')
    await callStudent(leaders['5'],'personalPractice',{base:'나선전위',word:'칼날전위'},'FAILED_PRECONDITION')
    await admin('pause')
  }
  const lastAttempt = number === 3 ? 3 : 1
  for (let attempt=1;attempt<=lastAttempt;attempt++) {
    round = (await publicState()).round
    assert.equal(round.attempt, attempt)
    assert.equal(round.phase, attempt === 1 ? 'hint' : 'guess')
    if (attempt === 1) {
      if (number === 1) {
        const hostMember = students.find(student => student.team === host)
        if (hostMember) {
          await callStudent(hostMember,'hint',{round:round.key,word:'슬립'},'PERMISSION_DENIED')
          await callStudent(hostMember,'suggest',{round:round.key,word:'슬립'},'PERMISSION_DENIED')
        }
        await callStudent(leaders[others[0]],'hint',{round:round.key,word:'슬립'},'PERMISSION_DENIED')
        await callStudent(leaders[host],'hint',{round:round.key,word:selected[host]},'FAILED_PRECONDITION')
      }
      const hintDeadline = round.deadline
      if (number === 1) {
        const below = await callStudent(leaders[host],'hint',{round:round.key,word:'커피'})
        assert(below.score < rules.stop)
        assert.equal((await publicState()).round.phase,'hint')
        await callStudent(leaders[others[0]],'guess',{round:round.key,attempt,word:selected[host],requestId:randomUUID()},'FAILED_PRECONDITION')
        await new Promise(resolve=>setTimeout(resolve,2600))
      }
      if (number === 3) {
        for (const word of ['커피', '우유', '피아노']) {
          const hint = await callStudent(leaders[host],'hint',{round:round.key,word})
          assert(hint.score < 65)
          if (word !== '피아노') await new Promise(resolve=>setTimeout(resolve,2600))
        }
      } else {
        const hint = await callStudent(leaders[host],'hint',{round:round.key,word:'전위'})
        assert(hint.score >= rules.stop)
      }
      round = (await publicState()).round
      assert.equal(Boolean(round.automaticHint), number === 3)
      assert(Date.now() < hintDeadline, 'Guessing opened before the hint timer expired')
    } else {
      await callStudent(leaders[host],'hint',{round:round.key,word:'우유'},'FAILED_PRECONDITION')
    }
    assert.equal(round.phase,'guess')
    if (spectator && number === 1) {
      await callStudent(spectator, 'guess', {round: round.key, attempt, word: '우산', requestId: randomUUID()}, 'PERMISSION_DENIED')
    }
    assert.equal(round.hints.length,number === 3 ? 3 : number === 1 ? 2 : 1)
    assert(round.hintClosed && !round.closed)
    if (number === 1) {
      const guessingMember = students.find(student => student.team === others[0])
      if (guessingMember)
        await callStudent(guessingMember,'guess',{round:round.key,attempt,word:'우산',requestId:randomUUID()},'PERMISSION_DENIED')
    }
    if (number === 1) await guess(others[0], '전위', 'FAILED_PRECONDITION')
    const first = await guess(others[0], number === 3 ? '우산' : number === 1 ? selected[host] + '율' : selected[host])
    assert.deepEqual(first,{received:true})
    const collecting = (await publicState()).round
    assert.deepEqual(collecting.solved,[])
    assert.equal(collecting.publicGuesses?.[attempt], undefined)
    await admin('publishAttempt', {round: collecting.key, attempt}, 'FAILED_PRECONDITION')
    await callStudent(leaders[others[0]],'guess',{round:round.key,attempt,word:'우산',requestId:randomUUID()},'FAILED_PRECONDITION')
    const results = await Promise.all(others.slice(1).map(team=>guess(team, number === 3 ? '우산' : selected[host])))
    assert(results.every(result=>result.received))
    await callStudent(leaders[others[0]], 'publishAttempt', {round: round.key, attempt}, 'PERMISSION_DENIED')
    await admin('publishAttempt', {round: round.key, attempt})
    assert.equal((await publicState()).round.publicGuesses[attempt].length, others.length)
    if (attempt < lastAttempt) {
      const waiting = (await publicState()).round
      assert.equal(waiting.attempt, attempt)
      assert(waiting.awaitingNext)
      await callStudent(leaders[others[0]], 'startNextAttempt', {round: waiting.key, attempt}, 'PERMISSION_DENIED')
      await admin('startNextAttempt', {round: waiting.key, attempt})
    }
  }
  assert((await publicState()).round.closed)
  await read(`${publicPath}/reveals/${round.key}`, null, false)
  if (number === 3) {
    const reveal = await response(`${dbUrl}/${publicPath}/reveals/${round.key}`, leaders['1'].idToken)
    assert.equal(reveal.status, 404, 'An unsolved round must have no reveal document')
    assert.equal((await publicState()).round.publicAnswer, undefined)
  } else {
    assert.equal(doc(await read(`${publicPath}/reveals/${round.key}`,leaders['1'].idToken)).answer,selected[host])
    assert.equal((await publicState()).round.publicAnswer, selected[host])
  }
  assert.equal((await publicState()).round.gains[number === 3 ? host : others[0]],number === 3 ? 6 : 3)
  if (number < 3) await admin('next')
}
for (let number = 4; number <= groups.length; number++) {
  await admin('next')
  const current = (await publicState()).round
  mainHosts.push(current.host)
  assert.equal(current.number, number)
  assert.equal(current.attempt, 1)
  assert.equal(current.phase, 'hint')
  assert.equal(doc(await read(`${publicPath}/private/live`, adminToken)).answer, selected[current.host])
  await admin('close')
}
assert.deepEqual(mainHosts.sort(), [...groups].sort())
await admin('next',{},'FAILED_PRECONDITION')
await stage(5)
const final = await publicState()
assert.deepEqual(await call(null,'studentEntry'),{id:null})
assert.equal(final.completed.length, groups.length)
const results = await callStudent(leaders['1'],'results')
assert.equal(results.rounds.length, groups.length)
assert.equal(results.rounds.filter(round => Object.hasOwn(round, 'answer')).length, 2)
const exported = await admin('export')
assert.equal(exported.rounds.length, groups.length)
assert.equal(exported.roster.length,67)
await admin('reset')
assert.equal((await publicState()).completed.length,0)
assert.deepEqual((await publicState()).readyTeams,[])
assert.equal((await publicState()).stage,0)
assert.equal((await room('1',leaders['1'].idToken)).roster.filter(student=>student.uid).length,process.env.MATSCI_SKIP_LOAD ? 1 : 7)
await admin('delete')
assert.equal((await response(`${dbUrl}/${publicPath}`)).status,404)
const rehearsal = await call(adminToken, 'create', {rehearsal: true})
const rehearsalAdmin = (action, payload = {}, error) => call(adminToken, action, {id: rehearsal.id, ...payload}, error)
const rehearsalPlayer = await user()
const rehearsalStudent = (action, payload = {}, error) => call(rehearsalPlayer.idToken, action, {id: rehearsal.id, ...payload}, error)
const rehearsalState = async () => doc(await read(`sessions/${rehearsal.id}`))
await rehearsalAdmin('publishEntry', {}, 'FAILED_PRECONDITION')
await rehearsalStudent('publishProjector', {}, 'PERMISSION_DENIED')
await rehearsalAdmin('publishProjector')
assert.deepEqual(await call(null,'projectorEntry'), {id: rehearsal.id})
assert.deepEqual(await call(null,'studentEntry'), {id: null})
await rehearsalStudent('join', {name:'성효경', studentNumber: '11111110'}, 'PERMISSION_DENIED')
await rehearsalStudent('join', {name:'성효경', studentNumber: '11111111'})
assert.equal((await rehearsalState()).stage, 0)
assert.equal(doc(await read(`sessions/${rehearsal.id}/members/${rehearsalPlayer.localId}`, rehearsalPlayer.idToken)).team, '8')
await rehearsalStudent('stage', {stage: 3}, 'PERMISSION_DENIED')
await rehearsalAdmin('stage', {stage: 3})
const rehearsalTeam = team => read(`sessions/${rehearsal.id}/teams/${team}`, team === '8' ? rehearsalPlayer.idToken : adminToken).then(doc)
const team8 = await rehearsalTeam('8')
assert.notEqual(team8.leader, rehearsalPlayer.localId)
assert(team8.roster.some(member => member.virtual && member.id === team8.leader))
assert.equal(team8.roster.filter(member => member.virtual).length, 5)
assert.equal((await rehearsalTeam('1')).roster.filter(member => member.virtual).length, 7)
const answer8 = team8.candidates[0]
await rehearsalStudent('vote', {word: answer8.id})
await rehearsalStudent('choose', {word: answer8.id}, 'PERMISSION_DENIED')
await rehearsalAdmin('rehearsalChoose')
assert.equal((await rehearsalTeam('8')).selected.id, answer8.id)
await rehearsalAdmin('stage', {stage: 4})
let rehearsalRound = (await rehearsalState()).round
assert.equal(rehearsalRound.host, '1')
assert.equal((await rehearsalState()).gameMode, 'practice')
const rehearsalTurn = (action, error) => rehearsalAdmin(action, {round: rehearsalRound.key, attempt: rehearsalRound.attempt}, error)
await rehearsalTurn('rehearsalHint')
await rehearsalStudent('guess', {round: rehearsalRound.key, attempt: 1, requestId: randomUUID(), word: '우산'}, 'PERMISSION_DENIED')
await rehearsalTurn('rehearsalGuesses')
assert((await rehearsalState()).round.awaitingNext)
const rehearsalLive = () => read(`sessions/${rehearsal.id}/private/live`, adminToken).then(doc)
const rehearsalGuesses = (await rehearsalLive()).guesses
assert.equal(rehearsalGuesses.length, 9)
assert(rehearsalGuesses.some(guess => guess.team === '8'))
await rehearsalTurn('startNextAttempt')
assert.equal((await rehearsalState()).round.attempt, 2)
await rehearsalAdmin('close')
for (let number = 2; number <= 10; number++) {
  await rehearsalAdmin('next')
  rehearsalRound = (await rehearsalState()).round
  if (number === 8) {
    assert.equal(rehearsalRound.host, '8')
    await rehearsalStudent('hint', {round: rehearsalRound.key, word:'우산'}, 'PERMISSION_DENIED')
    const student8 = (await rehearsalTeam('8')).roster.find(member => member.uid === rehearsalPlayer.localId)
    await rehearsalAdmin('leader', {student: student8.id})
    assert.equal((await rehearsalTeam('8')).leader, rehearsalPlayer.localId)
    await rehearsalTurn('rehearsalHint', 'FAILED_PRECONDITION')
    const {seed, concept} = await import('../functions/vocabulary.cjs')
    const {knownScore} = await import('../functions/engine.cjs')
    const answer = concept((await rehearsalLive()).answer, seed)
    const hint = seed.find(word => {
      const score = knownScore(answer, concept(word.ko, seed))
      return score >= 65 && score < 100
    })
    await rehearsalStudent('hint', {round: rehearsalRound.key, word:hint.ko})
    await rehearsalTurn('rehearsalGuesses')
    assert(!(await rehearsalLive()).guesses.some(guess => guess.team === '8'))
  } else if (number === 9) {
    await rehearsalTurn('rehearsalHint')
    await rehearsalTurn('rehearsalGuesses')
    assert.equal((await rehearsalLive()).guesses.length, 8)
    assert.equal((await rehearsalState()).round.closed, false)
    await rehearsalStudent('guess', {
      round: rehearsalRound.key, attempt: 1, requestId: randomUUID(), word: (await rehearsalLive()).answer
    })
    assert.deepEqual((await rehearsalState()).round.solved, ['8'])
    continue
  }
  await rehearsalAdmin('close')
}
await rehearsalAdmin('startMain')
assert.equal((await rehearsalState()).gameMode, 'main')
assert.equal((await rehearsalState()).round.number, 1)
await rehearsalAdmin('delete')
assert.deepEqual(await call(null,'projectorEntry'), {id: null})
console.log('Firestore read boundaries, individual practice and stage rollback, four candidates per team, direct main-game start, randomized turns, and team member rehearsal, simultaneous scoring, export, reset, and delete passed')
