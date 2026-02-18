const BASE_RANKS = [
  'iron',
  'bronze',
  'silver',
  'gold',
  'platinum',
  'diamond',
  'ascendant',
  'immortal',
]

const DIVISIONS = [1, 2, 3]

function toTitleCase(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function normalizeRankKey(input?: string | null) {
  if (!input) return null
  const raw = String(input).trim().toLowerCase()
  if (!raw) return null

  const cleaned = raw.replace(/\s+/g, '_')
  if (cleaned === 'radiant') return 'radiant'

  if (BASE_RANKS.includes(cleaned)) return `${cleaned}_1`

  const match = cleaned.match(/^(iron|bronze|silver|gold|platinum|diamond|ascendant|immortal)_([1-3])$/)
  if (!match) return null
  return `${match[1]}_${match[2]}`
}

export function getRankLabel(input?: string | null) {
  const normalized = normalizeRankKey(input)
  if (!normalized) return 'Unranked'
  if (normalized === 'radiant') return 'Radiant'

  const [base, tier] = normalized.split('_')
  return `${toTitleCase(base)} ${tier}`
}

export function getRankIcon(input?: string | null) {
  const normalized = normalizeRankKey(input)
  if (!normalized) return '/ranks/iron/iron_1.png'
  if (normalized === 'radiant') return '/ranks/radiant/radiant.png'

  const [base, tier] = normalized.split('_')
  return `/ranks/${base}/${base}_${tier}.png`
}

export function getRankImagePath(input?: string | null) {
  return getRankIcon(input)
}

export const RANK_OPTIONS = [
  ...BASE_RANKS.flatMap((base) =>
    DIVISIONS.map((tier) => ({
      key: `${base}_${tier}`,
      label: `${toTitleCase(base)} ${tier}`,
      image: `/ranks/${base}/${base}_${tier}.png`,
    }))
  ),
  { key: 'radiant', label: 'Radiant', image: '/ranks/radiant/radiant.png' },
]
