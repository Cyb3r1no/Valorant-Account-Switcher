'use client'

import { AccountCard } from './account-card'
import type { Account } from '@/lib/accounts'
import { Button } from '@/components/ui/button'
import { Plus } from 'lucide-react'

interface AccountGridProps {
  accounts: Account[]
  onSwitch: (accountId: string) => void
  onAddAccount?: () => void
  onDeleteAccount?: (accountId: string) => void
  onEditAccount?: (accountId: string) => void
  switchingAccountId?: string | null
}

export function AccountGrid({
  accounts,
  onSwitch,
  onAddAccount,
  onDeleteAccount,
  onEditAccount,
  switchingAccountId,
}: AccountGridProps) {
  if (accounts.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-4">
        <div className="text-center mb-4">
          <p className="text-sm font-medium text-foreground">No accounts yet</p>
          <p className="text-xs text-muted-foreground mt-1">
            Add your first account to start switching
          </p>
        </div>
        <Button
          onClick={onAddAccount}
          disabled={!onAddAccount}
          className="gap-1.5"
        >
          <Plus className="h-4 w-4" />
          Add Account
        </Button>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-2.5 lg:grid-cols-3 xl:grid-cols-4">
      {accounts.map((account) => {
        const isSwitching = switchingAccountId === account.id
        const isOtherSwitching = !!switchingAccountId && !isSwitching

        return (
          <AccountCard
            key={account.id}
            username={account.username}
            rankKey={account.rankKey ?? null}
            lastUsedAt={account.lastUsedAt}
            onSwitch={() => onSwitch(account.id)}
            primaryActionDisabled={!!switchingAccountId}
            primaryActionLabel={isSwitching ? 'Switching...' : 'Switch'}
            isSwitching={isSwitching}
            isActive={isSwitching}
            onEdit={onEditAccount ? () => onEditAccount(account.id) : undefined}
            onDelete={onDeleteAccount ? () => onDeleteAccount(account.id) : undefined}
            deleteDisabled={!!switchingAccountId}
          />
        )
      })}
    </div>
  )
}
