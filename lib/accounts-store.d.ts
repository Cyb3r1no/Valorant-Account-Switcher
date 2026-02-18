export interface StoredAccount {
  id: string
  username: string
  password: string | null
  rankKey: string | null
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
}

export interface AccountsStoreLogger {
  debug(msg: string, meta?: Record<string, unknown>): void
  info(msg: string, meta?: Record<string, unknown>): void
  warn(msg: string, meta?: Record<string, unknown>): void
  error(msg: string, meta?: Record<string, unknown>): void
}

export const DEFAULT_ACCOUNTS_TXT: string

export function createAccountsStoreLogger(): AccountsStoreLogger

export function resolveAccountsTxtPath(opts?: { filePath?: string }): string

export function loadAccountsTxt(opts?: { filePath?: string; logger?: AccountsStoreLogger }): Promise<StoredAccount[]>

export function loadAccountById(
  accountId: string,
  opts?: { filePath?: string; logger?: AccountsStoreLogger }
): Promise<StoredAccount | null>

export function saveAccountsTxt(
  accounts: StoredAccount[],
  opts?: { filePath?: string; logger?: AccountsStoreLogger }
): Promise<void>

export function addAccountTxt(
  input: {
    username: string
    password: string
    rankKey?: string | null
  },
  opts?: { filePath?: string; logger?: AccountsStoreLogger }
): Promise<StoredAccount>

export function deleteAccountTxt(
  accountId: string,
  opts?: { filePath?: string; logger?: AccountsStoreLogger }
): Promise<{ deleted: boolean; remaining: number }>

export function updateAccountTxt(
  accountId: string,
  patch: {
    username?: string
    password?: string
    rankKey?: string | null
    lastUsedAt?: string | null
  },
  opts?: { filePath?: string; logger?: AccountsStoreLogger }
): Promise<{ updated: boolean; account: StoredAccount | null }>

export function touchAccountLastUsed(
  accountId: string,
  opts?: { filePath?: string; logger?: AccountsStoreLogger }
): Promise<{ updated: boolean; account: StoredAccount | null }>
