import { WORKSPACE_BACKUP_LIMITS } from './workspace-backup-schema'
import type { JsonValue } from '../domain/types'

export type BackupJsonByteCounter = 'encodedOutputBytes' | 'decodedInputBytes'
type WorkObserver = (counter: BackupJsonByteCounter, bytes: number) => void
let workObserver: WorkObserver | undefined
export function observeBackupJsonWork(observer: WorkObserver): () => void {
  workObserver = observer
  return () => { if (workObserver === observer) workObserver = undefined }
}
function observedBytes(observer: WorkObserver | undefined, counter: BackupJsonByteCounter, bytes: Uint8Array): Uint8Array {
  // Capture ownership at codec entry so late chunks cannot enter a successor observation interval
  // Diagnostics are optional and must never change decoding, packing, or failure behavior
  if (observer && observer === workObserver) { try { observer(counter, bytes.byteLength) } catch { /* Observers cannot affect the codec */ } }
  return bytes
}

const TEXT_SLICE = 8192
const MAX_CACHED_KEYS = 256
const MAX_CACHED_KEY_CODE_UNITS = 64
// V1 exports retain their original packing so accepted archives round-trip byte for byte
const LEGACY_PAGE_BYTES = 64 * 1024
const forbidden = new Set(['__proto__', 'constructor', 'prototype'])
const NON_ASCII_TEXT = /[^\x00-\x7f]/

function utf8Length(text: string): number {
  // ASCII JSON tokens have one byte per code unit; avoid scanning their individual characters in JavaScript
  if (!NON_ASCII_TEXT.test(text)) return text.length
  let bytes = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 0x80) bytes++
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++ }
    else bytes += 3
  }
  return bytes
}

// Token pages bound codec scratch space even when a saved string or catalog exceeds one frame
// Strings split by UTF-16 code units and JSON escaping preserves lone surrogates exactly
export function* encodeBackupJson(value: unknown, pageBytes = LEGACY_PAGE_BYTES, options?: { readonly packByBytes: boolean }): Generator<Uint8Array> {
  const observer = workObserver
  if (!Number.isSafeInteger(pageBytes) || pageBytes <= 0 || pageBytes > WORKSPACE_BACKUP_LIMITS.payload) throw new Error('Invalid backup metadata page target')
  // Legacy exports retain their conservative code-unit packing and historical identities
  // New captures can fill the same bounded format by measuring UTF-8 without allocating each token twice
  const pageLimit = options?.packByBytes ? pageBytes : Math.floor(pageBytes / 3)
  // The wrappers are fixed JSON syntax. Only the payload needs native escaping or number formatting
  // Retain short, repeated schema keys within this traversal while bounding scratch for arbitrary input keys
  const keyTokens = new Map<string, string>()
  function keyToken(key: string): string {
    const short = key.length <= MAX_CACHED_KEY_CODE_UNITS
    const cached = short ? keyTokens.get(key) : undefined
    if (cached !== undefined) return cached
    const text = '["key",' + JSON.stringify(key) + ']'
    if (short && keyTokens.size < MAX_CACHED_KEYS) keyTokens.set(key, text)
    return text
  }
  function* walk(initial: unknown): Generator<string> {
    type Frame = { readonly kind: 'array'; readonly value: readonly unknown[]; readonly depth: number; index: number }
      | { readonly kind: 'object'; readonly value: Record<string, unknown>; readonly keys: readonly string[]; readonly depth: number; index: number }
    const stack: Frame[] = []
    let value = initial, depth = 0
    // One frame per open container avoids a generator allocation and delegation at every metadata node
    // Preserve traversal, getter timing and string slicing because exact token pages define historical identities
    for (;;) {
      if (depth > WORKSPACE_BACKUP_LIMITS.depth) throw new Error('Backup metadata is too deeply nested')
      if (typeof value === 'string') {
        if (value.length <= TEXT_SLICE) yield '["text-value",' + JSON.stringify(value) + ']'
        else {
          yield '["string"]'
          for (let offset = 0; offset < value.length; offset += TEXT_SLICE) yield '["text",' + JSON.stringify(value.slice(offset, offset + TEXT_SLICE)) + ']'
          yield '["string-end"]'
        }
      } else if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) yield '["value",' + JSON.stringify(value) + ']'
      else if (Array.isArray(value)) { yield '["array"]'; stack.push({ kind: 'array', value, depth, index: 0 }) }
      else if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        yield '["object"]'; stack.push({ kind: 'object', value: value as Record<string, unknown>, keys: Object.keys(value), depth, index: 0 })
      } else throw new Error('Unsupported backup metadata value')
      for (;;) {
        const parent = stack.at(-1)
        if (!parent) return
        if (parent.kind === 'array' && parent.index < parent.value.length) {
          value = parent.value[parent.index++]; depth = parent.depth + 1
          break
        }
        if (parent.kind === 'object' && parent.index < parent.keys.length) {
          const key = parent.keys[parent.index++]!
          if (forbidden.has(key)) throw new Error('Unsafe backup metadata key')
          yield keyToken(key)
          value = parent.value[key]; depth = parent.depth + 1
          break
        }
        stack.pop(); yield '["end"]'
      }
    }
  }
  let page = '['
  let pageLength = 1
  const encoder = new TextEncoder()
  for (const text of walk(value)) {
    if (text.length > WORKSPACE_BACKUP_LIMITS.payload / 3 && encoder.encode(text).length > WORKSPACE_BACKUP_LIMITS.payload - 2) throw new Error('Backup metadata token exceeds frame bound')
    const textLength = options?.packByBytes ? utf8Length(text) : text.length
    if (page.length > 1 && pageLength + textLength + 2 > pageLimit) { yield observedBytes(observer, 'encodedOutputBytes', encoder.encode(page + ']')); page = '['; pageLength = 1 }
    pageLength += (page.length > 1 ? 1 : 0) + textLength
    page += (page.length > 1 ? ',' : '') + text
  }
  yield observedBytes(observer, 'encodedOutputBytes', encoder.encode(page + ']'))
}
export class BackupJsonReader {
  private readonly observer = workObserver
  private readonly stack: { value: JsonValue[] | Record<string, JsonValue>; key?: string }[] = []
  private text: string[] | undefined
  private root: JsonValue | undefined
  private assigned = false
  private nodes = 0
  private assign(value: JsonValue) {
    if (this.stack.length > WORKSPACE_BACKUP_LIMITS.depth) throw new Error('Backup metadata is too deeply nested')
    // Each node consumes input bytes, so this budget derives from the archive limit rather than a new content cap
    if (++this.nodes > WORKSPACE_BACKUP_LIMITS.bytes) throw new Error('Backup metadata node limit exceeded')
    const parent = this.stack.at(-1)
    if (!parent) { if (this.assigned) throw new Error('Duplicate backup metadata root'); this.root = value; this.assigned = true }
    else if (Array.isArray(parent.value)) parent.value.push(value)
    else { if (parent.key === undefined) throw new Error('Missing backup metadata key'); parent.value[parent.key] = value; parent.key = undefined }
  }
  consume(bytes: Uint8Array) {
    observedBytes(this.observer, 'decodedInputBytes', bytes)
    const tokens: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    this.consumeTokens(tokens)
  }
  tryConsumeCompletePage(bytes: Uint8Array, beforeConsume: () => void): boolean {
    let tokens: unknown
    try { tokens = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
    catch { return false }
    // Reserve framing limits before observer delivery or token mutation
    // Only parsing can miss: a rejected token must never be replayed through the scanner
    beforeConsume()
    observedBytes(this.observer, 'decodedInputBytes', bytes)
    this.consumeTokens(tokens)
    return true
  }
  private consumeTokens(tokens: unknown) {
    if (!Array.isArray(tokens) || !tokens.length) throw new Error('Invalid backup token page')
    for (const token of tokens) {
      if (!Array.isArray(token) || typeof token[0] !== 'string') throw new Error('Invalid backup token')
      const [kind, value] = token
      if (token.length !== (['key', 'text', 'text-value', 'value'].includes(kind) ? 2 : 1)) throw new Error('Invalid backup token arity')
      if (this.text && !['text', 'string-end'].includes(kind)) throw new Error('Interrupted backup string')
      if (kind === 'text-value') { if (typeof value !== 'string') throw new Error('Invalid backup text value'); this.assign(value) }
      else if (kind === 'string') { if (this.text) throw new Error('Nested backup string'); this.text = [] }
      else if (kind === 'text') { if (!this.text || typeof value !== 'string') throw new Error('Invalid backup string fragment'); this.text.push(value) }
      else if (kind === 'string-end') { if (!this.text) throw new Error('Missing backup string start'); this.assign(this.text.join('')); this.text = undefined }
      else if (kind === 'key') {
        const parent = this.stack.at(-1)
        if (!parent || Array.isArray(parent.value) || parent.key !== undefined || typeof value !== 'string' || forbidden.has(value) || Object.hasOwn(parent.value, value)) throw new Error('Duplicate or invalid backup key')
        parent.key = value
      } else if (kind === 'value') {
        if (!(value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value))) throw new Error('Invalid backup primitive')
        this.assign(value)
      } else if (kind === 'array' || kind === 'object') {
        if (this.stack.length > WORKSPACE_BACKUP_LIMITS.depth) throw new Error('Backup metadata is too deeply nested')
        const value = kind === 'array' ? [] : Object.create(null)
        this.assign(value); this.stack.push({ value })
      } else if (kind === 'end') {
        const parent = this.stack.pop()
        if (!parent || parent.key !== undefined) throw new Error('Invalid backup container end')
      } else throw new Error('Unknown backup token')
    }
  }
  finish(): JsonValue { if (!this.assigned || this.stack.length || this.text) throw new Error('Incomplete backup metadata'); return this.root! }
}
