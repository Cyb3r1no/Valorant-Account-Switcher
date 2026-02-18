'use client'

import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { RANK_OPTIONS } from '@/lib/ranks'
import { toast } from '@/hooks/use-toast'

interface AddAccountModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode?: 'add' | 'edit'
  accountId?: string
  initial?: {
    username: string
    password: string
    rankKey: string | null
  }
  onSaved: () => void
}

export function AddAccountModal({ open, onOpenChange, mode = 'add', accountId, initial, onSaved }: AddAccountModalProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [selectedRank, setSelectedRank] = useState('none')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)

  const isEdit = mode === 'edit'
  const title = isEdit ? 'Edit Account' : 'Add Account'
  const description = isEdit
    ? 'Update account credentials and rank.'
    : 'Store your Riot email and password for fast switching.'

  const rankValueFromInitial = useMemo(() => {
    const raw = initial?.rankKey ?? null
    return raw && RANK_OPTIONS.some((r) => r.key === raw) ? raw : 'none'
  }, [initial?.rankKey])

  useEffect(() => {
    if (!open) return
    setError(null)
    setSubmitting(false)
    setUsername(initial?.username ?? '')
    setPassword(initial?.password ?? '')
    setSelectedRank(rankValueFromInitial)
    setShowPassword(false)
  }, [open, initial?.username, initial?.password, rankValueFromInitial])

  const canSubmit = username.trim().length > 0 && password.length > 0 && !submitting

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setSubmitting(true)

    try {
      if (isEdit && !accountId) {
        throw new Error('Missing account id')
      }
      const payload = {
        username: username.trim(),
        password,
        rankKey: selectedRank === 'none' ? null : selectedRank,
      }

      const res = await fetch(isEdit && accountId ? `/api/accounts/${accountId}` : '/api/accounts', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      const data: any = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data?.error || `Request failed (${res.status})`)
      }

      onOpenChange(false)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px] bg-card border-border rounded-lg">
        <DialogHeader>
          <DialogTitle className="text-foreground text-lg">{title}</DialogTitle>
          <DialogDescription className="text-muted-foreground text-sm">{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <div className="grid gap-3 py-3">
            {error ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground">
                {error}
              </div>
            ) : null}
            <div className="grid gap-2">
              <Label htmlFor="username" className="text-foreground">
                Email
              </Label>
              <Input
                id="username"
                placeholder="you@example.com"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="bg-background border-border text-foreground"
                autoCapitalize="none"
                autoCorrect="off"
                autoFocus
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password" className="text-foreground">
                Password
              </Label>
              <Input
                id="password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="bg-background border-border text-foreground"
                autoComplete="new-password"
              />
              {isEdit ? (
                <div className="flex items-center justify-between rounded-md border border-border/60 px-3 py-2">
                  <div className="flex items-center gap-3">
                    <Switch checked={showPassword} onCheckedChange={setShowPassword} />
                    <span className="text-xs text-muted-foreground">Show password</span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(password)
                        toast({ title: 'Password copied' })
                      } catch (err) {
                        toast({ title: 'Copy failed', description: err instanceof Error ? err.message : String(err) })
                      }
                    }}
                    disabled={!password}
                  >
                    Copy Password
                  </Button>
                </div>
              ) : null}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="rank" className="text-foreground">
                Rank (optional)
              </Label>
              <Select value={selectedRank} onValueChange={setSelectedRank}>
                <SelectTrigger className="bg-background border-border text-foreground">
                  <SelectValue placeholder="Select rank" />
                </SelectTrigger>
                <SelectContent className="bg-card border-border">
                  <SelectItem value="none" className="text-foreground">
                    Unranked
                  </SelectItem>
                  {RANK_OPTIONS.map((rank) => (
                    <SelectItem key={rank.key} value={rank.key} className="text-foreground">
                      {rank.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter className="gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="border-border text-foreground hover:bg-secondary transition-colors"
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!canSubmit} className="bg-primary text-primary-foreground hover:bg-primary/90 transition-colors">
              {submitting ? (
                <span className="inline-flex items-center gap-1.5">
                  <Spinner className="size-3.5" />
                  Saving…
                </span>
              ) : (
                isEdit ? 'Save Changes' : 'Add Account'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
