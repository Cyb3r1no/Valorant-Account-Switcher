'use client'

import { Button } from '@/components/ui/button'
import { Plus } from 'lucide-react'

interface HeaderProps {
  onAddAccount?: () => void
  addDisabled?: boolean
}

export function Header({ onAddAccount, addDisabled }: HeaderProps) {
  return (
    <header className="border-b border-border bg-card/50 backdrop-blur-sm">
      <div className="container mx-auto flex h-12 items-center justify-between px-3">
        <h1 className="text-xl font-bold text-foreground">
          Valorant Account Switcher
        </h1>
        <Button 
          size="sm"
          onClick={onAddAccount}
          disabled={addDisabled || !onAddAccount}
          className="bg-primary text-primary-foreground hover:bg-primary/90 font-semibold transition-colors"
        >
          <Plus className="mr-1.5 h-4 w-4" />
          Add Account
        </Button>
      </div>
    </header>
  )
}
