import { initializeApp } from 'firebase/app'
import { connectAuthEmulator, getAuth } from 'firebase/auth'
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore'
import { connectFunctionsEmulator, getFunctions, httpsCallable, httpsCallableFromURL } from 'firebase/functions'

const env = import.meta.env
export const emulated = env.VITE_USE_EMULATORS === 'true' || (env.DEV && !env.VITE_FIREBASE_PROJECT_ID)
export const configured = emulated || Boolean(env.VITE_FIREBASE_PROJECT_ID && env.VITE_FIREBASE_API_KEY && env.VITE_FIREBASE_AUTH_DOMAIN && env.VITE_FIREBASE_APP_ID)
export const testTeam = new URLSearchParams(location.hash.split("?")[1]).get("test")?.match(/^(10|[1-9])$/)?.[0]
const app = initializeApp({
  projectId: emulated ? 'demo-matsci' : env.VITE_FIREBASE_PROJECT_ID || 'matsci-unconfigured',
  apiKey: emulated ? 'demo-key' : env.VITE_FIREBASE_API_KEY || 'unconfigured',
  appId: env.VITE_FIREBASE_APP_ID || '1:123:web:456',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || 'demo-matsci.firebaseapp.com',
}, testTeam ? `student-test-${testTeam}` : undefined)
export const auth = getAuth(app)
export const db = getFirestore(app)
const functions = getFunctions(app, 'asia-northeast3')
if (emulated) {
  const host = location.hostname
  connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true })
  connectFirestoreEmulator(db, host, 8080)
  connectFunctionsEmulator(functions, host, 5001)
}
const backendUrl = env.VITE_GAME_COMMAND_URL
const gameCommand = !emulated && backendUrl
  ? httpsCallableFromURL<Record<string, unknown>, unknown>(functions, backendUrl, { timeout: 125000 })
  : httpsCallable<Record<string, unknown>, unknown>(functions, 'command', { timeout: 125000 })
export const invoke = async <T = Record<string, unknown>>(action: string, data: Record<string, unknown> = {}) =>
  (await gameCommand({ action, ...data })).data as T
