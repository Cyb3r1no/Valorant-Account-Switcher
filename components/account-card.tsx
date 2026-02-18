'use client'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { Pencil, Trash2 } from 'lucide-react'
import { getRankIcon, getRankLabel, normalizeRankKey } from '@/lib/ranks'

interface AccountCardProps {
  username: string
  rankKey?: string | null
  onSwitch?: () => void
  primaryActionLabel?: string
  primaryActionDisabled?: boolean
  isSwitching?: boolean
  isActive?: boolean
  lastUsedAt?: string | null
  onEdit?: () => void
  onDelete?: () => void
  deleteDisabled?: boolean
}

export function AccountCard({
  username,
  rankKey,
  onSwitch,
  primaryActionLabel = 'Switch',
  primaryActionDisabled = true,
  isSwitching = false,
  isActive = false,
  lastUsedAt,
  onEdit,
  onDelete,
  deleteDisabled = false,
}: AccountCardProps) {
  // Format last used as relative time
  const formatLastUsed = (dateStr: string | null) => {
    if (!dateStr) return 'Never used'
    const date = new Date(dateStr)
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffMins = Math.floor(diffMs / 60000)
    const diffHours = Math.floor(diffMs / 3600000)
    const diffDays = Math.floor(diffMs / 86400000)
    
    if (diffMins < 1) return 'Just now'
    if (diffMins < 60) return `${diffMins}m ago`
    if (diffHours < 24) return `${diffHours}h ago`
    if (diffDays < 7) return `${diffDays}d ago`
    return date.toLocaleDateString()
  }

  const normalizedRank = normalizeRankKey(rankKey)
  const rankLabel = getRankLabel(normalizedRank)
  const rankIcon = getRankIcon(normalizedRank)
  const rankTone = (normalizedRank ? normalizedRank.split('_')[0] : 'unranked') as keyof typeof rankColors
  
  const rankColors = {
    iron: 'text-slate-400',
    bronze: 'text-amber-600',
    silver: 'text-slate-300',
    gold: 'text-yellow-400',
    platinum: 'text-cyan-400',
    diamond: 'text-sky-400',
    ascendant: 'text-emerald-400',
    immortal: 'text-rose-400',
    radiant: 'text-orange-400',
    unranked: 'text-muted-foreground',
  } as const
  
  const rankColor = rankColors[rankTone] ?? rankColors.unranked

  return (
    <Card
      className={`group relative overflow-hidden border-border/60 bg-card/80 transition-all duration-150 ${
        isActive 
          ? 'ring-2 ring-primary border-primary/40' 
          : 'hover:border-border hover:bg-card'
      } ${isSwitching ? 'opacity-90' : ''}`}
    >
      <div className="p-3">
        {/* Header row: Username + Rank */}
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <img src={rankIcon} alt="" className="h-6 w-6 flex-shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground truncate leading-tight">
                {username}
              </h3>
              <p className={`text-[10px] font-medium ${rankColor}`}>
                {rankLabel}
              </p>
            </div>
          </div>
          
          {/* Secondary actions - icon buttons */}
          <div className="flex items-center gap-0.5 flex-shrink-0">
            <button
              type="button"
              onClick={onEdit}
              disabled={!onEdit || deleteDisabled}
              className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-secondary/50 rounded transition-colors disabled:opacity-40 disabled:pointer-events-none"
              title="Edit account"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onDelete}
              disabled={deleteDisabled || !onDelete}
              className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded transition-colors disabled:opacity-40 disabled:pointer-events-none"
              title="Delete account"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Switch button - full width, primary action */}
        <Button
          onClick={onSwitch}
          disabled={primaryActionDisabled || !onSwitch}
          className={`w-full h-9 font-medium transition-all ${
            isSwitching 
              ? 'bg-primary/80' 
              : 'bg-primary hover:bg-primary/90'
          }`}
        >
          {isSwitching ? (
            <span className="inline-flex items-center gap-2">
              <Spinner className="h-3.5 w-3.5" />
              <span>Switching...</span>
            </span>
          ) : (
            primaryActionLabel
          )}
        </Button>

        {/* Last used - subtle footer */}
        <p className="mt-1.5 text-[10px] text-muted-foreground/70 text-center">
          {formatLastUsed(lastUsedAt ?? null)}
        </p>
      </div>
    </Card>
  )
}
