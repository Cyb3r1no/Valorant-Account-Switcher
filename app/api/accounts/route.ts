import { NextResponse } from 'next/server'
import { unstable_noStore as noStore } from 'next/cache'

import { addAccountTxt, loadAccountsTxt } from '@/lib/accounts-store.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type AccountSummary = {
  id: string
  username: string
  rankKey: string | null
  createdAt: string
  lastUsedAt: string | null
  updatedAt: string
}

export async function GET() {
  noStore()

  const accounts = await loadAccountsTxt()
  console.log(
    '[DEBUG] ACCOUNTS LOADED:',
    accounts.map((a) => ({
      id: a.id,
      username: a.username,
      passwordLength: a.password?.length,
    }))
  )
  const safe: AccountSummary[] = accounts.map((a) => ({
    id: a.id,
    username: a.username,
    rankKey: a.rankKey ?? null,
    createdAt: a.createdAt,
    lastUsedAt: a.lastUsedAt,
    updatedAt: a.updatedAt,
  }))

  return NextResponse.json(
    { accounts: safe },
    {
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    },
  )
}

export async function POST(request: Request) {
  noStore()

  try {
    const body: {
      username?: string
      password?: string
      rankKey?: string | null
    } = await request.json()

    if (!body.username || !body.password) {
      return NextResponse.json({ error: 'username and password are required' }, { status: 400 })
    }

    const created = await addAccountTxt({
      username: body.username,
      password: body.password,
      rankKey: typeof body.rankKey === 'string' ? body.rankKey : null,
    })

    const safe: AccountSummary = {
      id: created.id,
      username: created.username,
      rankKey: created.rankKey ?? null,
      createdAt: created.createdAt,
      lastUsedAt: created.lastUsedAt,
      updatedAt: created.updatedAt,
    }

    return NextResponse.json({ account: safe }, { status: 201 })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 400 })
  }
}
