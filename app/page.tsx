'use client'

import { useEffect, useRef, useState } from 'react'
import { Header } from '@/components/header'
import { AccountGrid } from '@/components/account-grid'
import { AddAccountModal } from '@/components/add-account-modal'
import { Toaster } from '@/components/ui/toaster'
import type { Account } from '@/lib/accounts'
import { toast } from '@/hooks/use-toast'
import { normalizeRankKey } from '@/lib/ranks'
import { Spinner } from '@/components/ui/spinner'

type ApiAccount = {
  id: string
  username: string
  rankKey: string | null
  lastUsedAt: string | null
  updatedAt: string
}

type ApiAccountDetail = ApiAccount & {
  password: string | null
}

type UiAccount = Account & {
  lastUsedAt: string | null
}

export default function Page() {
  const [accounts, setAccounts] = useState<UiAccount[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [isAddOpen, setIsAddOpen] = useState(false)
  const [editTarget, setEditTarget] = useState<{
    id: string
    username: string
    password: string
    rankKey: string | null
  } | null>(null)
  const [switchingId, setSwitchingId] = useState<string | null>(null)
  const [switchStep, setSwitchStep] = useState<string | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const switchingRef = useRef(false)

  const isSwitching = Boolean(switchingId)

  async function loadAccounts() {
    const res = await fetch('/api/accounts', { cache: 'no-store' })
    if (!res.ok) throw new Error(`Failed to load accounts (${res.status})`)

    const data: { accounts: ApiAccount[] } = await res.json()
    // Keep accounts in insertion order - do not sort
    // Active account is visually highlighted without changing grid position
    const mapped: UiAccount[] = data.accounts.map((a) => ({
      id: a.id,
      username: a.username,
      rankKey: normalizeRankKey(a.rankKey),
      lastUsedAt: a.lastUsedAt,
    }))
    setAccounts(mapped)
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        setLoading(true)
        setLoadError(null)
        await loadAccounts()
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const startSwitch = (accountId: string) => {
    if (switchingRef.current || switchingId) return
    switchingRef.current = true

    setSwitchingId(accountId)
    setSwitchStep('Starting…')
    setSwitchError(null)

    ;(async () => {
      try {
        const res = await fetch('/api/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accountId }),
        })

        if (!res.ok || !res.body) {
          const data: any = await res.json().catch(() => ({}))
          throw new Error(data?.error || `Switch request failed (${res.status})`)
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder('utf-8')
        let buffer = ''

        let finalOk: boolean | null = null
        let finalError: string | null = null

        const processEventBlock = (block: string) => {
          const lines = block.split(/\r?\n/)
          let event = 'message'
          let data = ''
          for (const line of lines) {
            if (line.startsWith('event:')) event = line.slice(6).trim()
            if (line.startsWith('data:')) data += line.slice(5).trim()
          }

          if (!data) return
          let payload: any
          try {
            payload = JSON.parse(data)
          } catch {
            payload = { message: data }
          }

          if (event === 'step') {
            const stepKey = payload?.meta?.step
            const stepMessage =
              stepKey === 'stopping'
                ? 'Stopping Riot...'
                : stepKey === 'starting'
                  ? 'Starting Riot...'
                  : stepKey === 'waiting'
                    ? 'Waiting for login screen...'
                    : stepKey === 'autofill'
                      ? 'Autofilling credentials...'
                      : payload?.message ?? 'Working…'
            setSwitchStep(stepMessage)
          } else if (event === 'error') {
            const msg = payload?.message ?? 'Switch failed'
            finalError = msg
            setSwitchError(msg)
          } else if (event === 'result') {
            finalOk = !!payload?.ok
            if (!finalOk) {
              finalError = payload?.error ?? 'Unknown error'
              setSwitchError(finalError)
            }
          }
        }

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })

          let idx
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 2)
            if (block.trim()) processEventBlock(block)
          }
        }

        if (finalOk) {
          await loadAccounts()
          toast({
            title: 'Switch started',
            description: 'Complete verification in Riot Client if prompted.',
          })
        } else {
          const msg = finalError ?? 'Unknown error'
          toast({ title: 'Switch failed', description: msg })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        setSwitchError(msg)
        toast({ title: 'Switch failed', description: msg })
      } finally {
        setSwitchStep(null)
        setSwitchingId(null)
        switchingRef.current = false
      }
    })()
  }

  const handleSwitch = (accountId: string) => startSwitch(accountId)

  const handleSaved = async () => {
    try {
      await loadAccounts()
      toast({ title: 'Account added', description: 'Ready to switch.' })
    } catch (err) {
      toast({ title: 'Update failed', description: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleDelete = async (accountId: string) => {
    const target = accounts.find((a) => a.id === accountId)
    const ok = window.confirm(`Delete account "${target?.username ?? 'Unknown'}"?`)
    if (!ok) return
    try {
      const res = await fetch(`/api/accounts/${accountId}`, { method: 'DELETE' })
      const data: any = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `Delete failed (${res.status})`)
      await loadAccounts()
      toast({ title: 'Account deleted', description: 'Account removed.' })
    } catch (err) {
      toast({ title: 'Delete failed', description: err instanceof Error ? err.message : String(err) })
    }
  }

  const handleEdit = async (accountId: string) => {
    try {
      const res = await fetch(`/api/accounts/${accountId}`, { cache: 'no-store' })
      const data: { account?: ApiAccountDetail; error?: string } = await res.json().catch(() => ({}))
      if (!res.ok || !data.account) {
        throw new Error(data?.error || `Failed to load account (${res.status})`)
      }
      setEditTarget({
        id: data.account.id,
        username: data.account.username,
        password: data.account.password ?? '',
        rankKey: normalizeRankKey(data.account.rankKey),
      })
    } catch (err) {
      toast({ title: 'Edit failed', description: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <Header onAddAccount={() => setIsAddOpen(true)} addDisabled={isSwitching} />

      <main className="container mx-auto px-3 py-3">
        {/* Status banner - only show errors (switching feedback is in cards now) */}
        {switchError && !switchingId ? (
          <div className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
            <p className="text-xs font-medium text-destructive">
              Switch failed: {switchError}
            </p>
          </div>
        ) : null}

        {loading ? (
          <div className="flex flex-col items-center justify-center py-16">
            <Spinner className="h-5 w-5 text-primary mb-2" />
            <p className="text-xs text-muted-foreground">Loading accounts...</p>
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center justify-center py-16">
            <p className="text-sm font-medium text-foreground">Failed to load</p>
            <p className="text-xs text-muted-foreground mt-1">{loadError}</p>
          </div>
        ) : (
          <AccountGrid
            accounts={accounts}
            onSwitch={handleSwitch}
            onAddAccount={isSwitching ? undefined : () => setIsAddOpen(true)}
            onEditAccount={isSwitching ? undefined : (id) => handleEdit(id)}
            onDeleteAccount={isSwitching ? undefined : (id) => handleDelete(id)}
            switchingAccountId={switchingId}
          />
        )}
      </main>

      {/* Switching overlay - minimal, non-blocking info */}
      {isSwitching ? (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50">
          <div className="flex items-center gap-2.5 rounded-full border border-border bg-card/95 backdrop-blur-sm px-4 py-2 shadow-lg">
            <Spinner className="h-3.5 w-3.5 text-primary" />
            <span className="text-xs font-medium text-foreground">{switchStep ?? 'Switching...'}</span>
          </div>
        </div>
      ) : null}

      <AddAccountModal open={isAddOpen} onOpenChange={setIsAddOpen} onSaved={handleSaved} />

      <AddAccountModal
        open={!!editTarget}
        onOpenChange={(open) => {
          if (!open) setEditTarget(null)
        }}
        mode="edit"
        accountId={editTarget?.id}
        initial={
          editTarget
            ? {
                username: editTarget.username,
                password: editTarget.password,
                rankKey: editTarget.rankKey,
              }
            : undefined
        }
        onSaved={async () => {
          setEditTarget(null)
          try {
            await loadAccounts()
            toast({ title: 'Account updated', description: 'Changes saved.' })
          } catch (err) {
            toast({ title: 'Update failed', description: err instanceof Error ? err.message : String(err) })
          }
        }}
      />

      <Toaster />
    </div>
  )
}
