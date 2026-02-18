import fs from 'node:fs/promises'
import fssync from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const DEFAULT_ACCOUNTS_TXT = 'accounts.txt'

/**
 * @typedef {Object} StoredAccount
 * @property {string} id
 * @property {string} username
 * @property {string | null} password
 * @property {string | null} rankKey
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string | null} lastUsedAt
 */

/**
 * @typedef {Object} AccountsStoreLogger
 * @property {(msg: string, meta?: Record<string, unknown>) => void} debug
 * @property {(msg: string, meta?: Record<string, unknown>) => void} info
 * @property {(msg: string, meta?: Record<string, unknown>) => void} warn
 * @property {(msg: string, meta?: Record<string, unknown>) => void} error
 */

function nowIso() {
  return new Date().toISOString()
}

/** @returns {AccountsStoreLogger} */
export function createAccountsStoreLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: (msg, meta) => console.warn(msg, meta ?? ''),
    error: (msg, meta) => console.error(msg, meta ?? ''),
  }
}

/**
 * Resolve the path to the accounts.txt file.
 *
 * Order:
 *  1) explicit `filePath`
 *  2) env `SWITCHER_ACCOUNTS_TXT`
 *  3) `<repoRoot>/accounts.txt` (process.cwd())
 *
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 */
export function resolveAccountsTxtPath(opts = {}) {
  const p = opts.filePath ?? process.env.SWITCHER_ACCOUNTS_TXT ?? path.join(process.cwd(), DEFAULT_ACCOUNTS_TXT)
  return path.resolve(p)
}

/**
 * Ensure the parent directory exists.
 * @param {string} filePath
 */
async function ensureParentDir(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
}

/**
 * Write a file with a basic atomic strategy.
 * - Writes to a temp file
 * - Renames existing target to .bak
 * - Renames temp to target
 * - Deletes .bak on success
 *
 * @param {string} filePath
 * @param {string} contents
 */
async function atomicWriteFile(filePath, contents) {
  await ensureParentDir(filePath)

  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  const tmpPath = path.join(dir, `.${base}.tmp-${crypto.randomUUID()}`)
  const bakPath = path.join(dir, `.${base}.bak`)

  await fs.writeFile(tmpPath, contents, 'utf8')

  const targetExists = fssync.existsSync(filePath)
  if (targetExists) {
    try {
      await fs.rename(filePath, bakPath)
    } catch {
      // ignore
    }
  }

  try {
    await fs.rename(tmpPath, filePath)
    try {
      if (fssync.existsSync(bakPath)) await fs.unlink(bakPath)
    } catch {
      // ignore
    }
  } catch (err) {
    try {
      if (fssync.existsSync(bakPath) && !fssync.existsSync(filePath)) {
        await fs.rename(bakPath, filePath)
      }
    } catch {
      // ignore
    }
    try {
      if (fssync.existsSync(tmpPath)) await fs.unlink(tmpPath)
    } catch {
      // ignore
    }
    throw err
  }
}

/**
 * Parse accounts from text.
 * Supported formats:
 * - JSON array: [ { ... }, { ... } ]
 * - JSON lines: one object per line
 *
 * @param {string} text
 * @returns {StoredAccount[]}
 */
function parseAccountsText(text) {
  const trimmed = text.trim()
  if (!trimmed) return []

  try {
    const parsed = JSON.parse(trimmed)
    if (Array.isArray(parsed)) return parsed
    if (parsed && typeof parsed === 'object') return [parsed]
  } catch {
    // fall through
  }

  const out = []
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  for (const line of lines) {
    out.push(JSON.parse(line))
  }
  return out
}

/**
 * Best-effort sanitize and normalize loaded account objects.
 * @param {any[]} raw
 * @returns {StoredAccount[]}
 */
function normalizeAccounts(raw) {
  const out = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    if (typeof r.id !== 'string') continue
    if (typeof r.username !== 'string') continue

    out.push({
      id: r.id,
      username: r.username,
      password: typeof r.password === 'string' ? r.password : null,
      rankKey: typeof r.rankKey === 'string' ? r.rankKey : null,
      createdAt: typeof r.createdAt === 'string' ? r.createdAt : nowIso(),
      updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : nowIso(),
      lastUsedAt: typeof r.lastUsedAt === 'string' ? r.lastUsedAt : null,
    })
  }
  return out
}

/**
 * Load accounts from `accounts.txt`.
 * Missing file returns [].
 * Corrupt content is backed up to `accounts.txt.corrupt-<timestamp>` and returns [].
 *
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 * @param {AccountsStoreLogger} [opts.logger]
 * @returns {Promise<StoredAccount[]>}
 */
export async function loadAccountsTxt(opts = {}) {
  const logger = opts.logger ?? createAccountsStoreLogger()
  const filePath = resolveAccountsTxtPath({ filePath: opts.filePath })

  try {
    const text = await fs.readFile(filePath, 'utf8')
    const parsed = parseAccountsText(text)
    const accounts = normalizeAccounts(parsed)
    logger.debug('Loaded accounts', { filePath, count: accounts.length })
    return accounts
  } catch (err) {
    if (err && typeof err === 'object' && /** @type {any} */ (err).code === 'ENOENT') {
      logger.debug('Accounts file missing; returning empty', { filePath })
      return []
    }

    const stamp = nowIso().replace(/[:.]/g, '-')
    const corruptPath = `${filePath}.corrupt-${stamp}`
    try {
      await fs.copyFile(filePath, corruptPath)
    } catch {
      // ignore
    }
    logger.warn('Failed to load accounts; returning empty', { filePath, corruptPath, error: String(err?.message ?? err) })
    return []
  }
}

/**
 * Load a single account by id.
 *
 * @param {string} accountId
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 * @param {AccountsStoreLogger} [opts.logger]
 * @returns {Promise<StoredAccount | null>}
 */
export async function loadAccountById(accountId, opts = {}) {
  const logger = opts.logger ?? createAccountsStoreLogger()
  if (!accountId || typeof accountId !== 'string') throw new Error('accountId is required')
  const accounts = await loadAccountsTxt({ filePath: opts.filePath, logger })
  const account = accounts.find((a) => a.id === accountId) ?? null
  if (account) {
    logger.info('Loaded account', { username: account.username })
  }
  return account
}

/**
 * Save accounts to `accounts.txt`.
 *
 * @param {StoredAccount[]} accounts
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 * @param {AccountsStoreLogger} [opts.logger]
 */
export async function saveAccountsTxt(accounts, opts = {}) {
  const logger = opts.logger ?? createAccountsStoreLogger()
  const filePath = resolveAccountsTxtPath({ filePath: opts.filePath })
  const text = JSON.stringify(accounts, null, 2) + '\n'
  await atomicWriteFile(filePath, text)
  logger.debug('Saved accounts', { filePath, count: accounts.length })
}

/**
 * Add an account to `accounts.txt`.
 *
 * @param {Object} input
 * @param {string} input.username
 * @param {string} input.password
 * @param {string | null} [input.rankKey]
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 * @param {AccountsStoreLogger} [opts.logger]
 * @returns {Promise<StoredAccount>}
 */
export async function addAccountTxt(input, opts = {}) {
  const logger = opts.logger ?? createAccountsStoreLogger()
  const filePath = resolveAccountsTxtPath({ filePath: opts.filePath })

  if (!input || typeof input !== 'object') throw new Error('Invalid input')
  if (!input.username || typeof input.username !== 'string') throw new Error('username is required')
  if (!input.password || typeof input.password !== 'string') throw new Error('password is required')

  const accounts = await loadAccountsTxt({ filePath, logger })
  const now = nowIso()

  const username = input.username.trim()
  if (!username) throw new Error('username is required')

  const dupe = accounts.find((a) => a.username.toLowerCase() === username.toLowerCase())
  if (dupe) throw new Error('account already exists')

  /** @type {StoredAccount} */
  const account = {
    id: crypto.randomUUID(),
    username,
    password: input.password,
    rankKey: typeof input.rankKey === 'string' ? input.rankKey : null,
    createdAt: now,
    updatedAt: now,
    lastUsedAt: null,
  }

  accounts.push(account)
  await saveAccountsTxt(accounts, { filePath, logger })
  logger.info('Account added', { filePath, id: account.id, username: account.username })
  return account
}

/**
 * Delete an account by id from `accounts.txt`.
 *
 * @param {string} accountId
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 * @param {AccountsStoreLogger} [opts.logger]
 * @returns {Promise<{ deleted: boolean, remaining: number }>}
 */
export async function deleteAccountTxt(accountId, opts = {}) {
  const logger = opts.logger ?? createAccountsStoreLogger()
  const filePath = resolveAccountsTxtPath({ filePath: opts.filePath })
  if (!accountId || typeof accountId !== 'string') throw new Error('accountId is required')

  const accounts = await loadAccountsTxt({ filePath, logger })
  const before = accounts.length
  const afterAccounts = accounts.filter((a) => a.id !== accountId)
  const deleted = afterAccounts.length !== before

  if (deleted) {
    await saveAccountsTxt(afterAccounts, { filePath, logger })
    logger.info('Account deleted', { filePath, id: accountId })
  } else {
    logger.warn('Account not found for deletion', { filePath, id: accountId })
  }

  return { deleted, remaining: afterAccounts.length }
}

/**
 * Update an account by id in `accounts.txt`.
 *
 * Notes:
 * - `password`: if omitted/undefined, the existing password is preserved.
 * - `password`: if provided as an empty string, the existing password is preserved.
 *
 * @param {string} accountId
 * @param {Object} patch
 * @param {string} [patch.username]
 * @param {string} [patch.password]
 * @param {string | null} [patch.rankKey]
 * @param {string | null} [patch.lastUsedAt]
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 * @param {AccountsStoreLogger} [opts.logger]
 * @returns {Promise<{ updated: boolean, account: StoredAccount | null }>}
 */
export async function updateAccountTxt(accountId, patch, opts = {}) {
  const logger = opts.logger ?? createAccountsStoreLogger()
  const filePath = resolveAccountsTxtPath({ filePath: opts.filePath })
  if (!accountId || typeof accountId !== 'string') throw new Error('accountId is required')
  if (!patch || typeof patch !== 'object') throw new Error('patch is required')

  const accounts = await loadAccountsTxt({ filePath, logger })
  const idx = accounts.findIndex((a) => a.id === accountId)
  if (idx === -1) {
    logger.warn('Account not found for update', { filePath, id: accountId })
    return { updated: false, account: null }
  }

  const existing = accounts[idx]
  const nextUsername = typeof patch.username === 'string' ? patch.username.trim() : existing.username

  if (!nextUsername) throw new Error('username is required')

  const dupe = accounts.find((a) => a.id !== accountId && a.username.toLowerCase() === nextUsername.toLowerCase())
  if (dupe) throw new Error('username already exists')

  const nextPassword =
    typeof patch.password === 'string' && patch.password.length > 0 ? patch.password : existing.password

  const nextRankKey =
    typeof patch.rankKey === 'string'
      ? patch.rankKey
      : patch.rankKey === null
        ? null
        : existing.rankKey ?? null

  const updated = {
    ...existing,
    username: nextUsername,
    password: nextPassword,
    rankKey: nextRankKey,
    lastUsedAt: typeof patch.lastUsedAt === 'string' ? patch.lastUsedAt : existing.lastUsedAt,
    updatedAt: nowIso(),
  }

  accounts[idx] = updated
  await saveAccountsTxt(accounts, { filePath, logger })
  logger.info('Account updated', { filePath, id: accountId, username: updated.username })

  return { updated: true, account: updated }
}

/**
 * Touch an account's last-used timestamp.
 *
 * @param {string} accountId
 * @param {Object} [opts]
 * @param {string} [opts.filePath]
 * @param {AccountsStoreLogger} [opts.logger]
 * @returns {Promise<{ updated: boolean, account: StoredAccount | null }>}
 */
export async function touchAccountLastUsed(accountId, opts = {}) {
  const logger = opts.logger ?? createAccountsStoreLogger()
  const filePath = resolveAccountsTxtPath({ filePath: opts.filePath })
  if (!accountId || typeof accountId !== 'string') throw new Error('accountId is required')

  const accounts = await loadAccountsTxt({ filePath, logger })
  const idx = accounts.findIndex((a) => a.id === accountId)
  if (idx === -1) {
    logger.warn('Account not found for last-used update', { filePath, id: accountId })
    return { updated: false, account: null }
  }

  const existing = accounts[idx]
  const updated = {
    ...existing,
    lastUsedAt: nowIso(),
    updatedAt: nowIso(),
  }

  accounts[idx] = updated
  await saveAccountsTxt(accounts, { filePath, logger })
  logger.info('Account last-used updated', { filePath, id: accountId })
  return { updated: true, account: updated }
}
