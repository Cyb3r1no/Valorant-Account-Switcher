import { NextResponse } from 'next/server'
import { unstable_noStore as noStore } from 'next/cache'

import { deleteAccountTxt, loadAccountsTxt, updateAccountTxt } from '@/lib/accounts-store.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type AccountSummary = {
  id: string
  username: string
  password?: string | null
  rankKey: string | null
  createdAt: string
  lastUsedAt: string | null
  updatedAt: string
}

export async function GET(_: Request, ctx: { params: Promise<{ id: string }> }) {
  noStore()
  const { id } = await ctx.params
  const accounts = await loadAccountsTxt()
  const a = accounts.find((x) => x.id === id)
  if (!a) return NextResponse.json({ error: 'not found' }, { status: 404 })

  const safe: AccountSummary = {
    id: a.id,
    username: a.username,
    password: a.password ?? null,
    rankKey: a.rankKey ?? null,
    createdAt: a.createdAt,
    lastUsedAt: a.lastUsedAt,
    updatedAt: a.updatedAt,
  }

  return NextResponse.json({ account: safe })
}

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  noStore()
  const { id } = await ctx.params

  try {
    const body: {
      username?: string
      password?: string
      rankKey?: string | null
    } = await request.json()

    const res = await updateAccountTxt(id, {
      username: body.username,
      password: typeof body.password === 'string' ? body.password : undefined,
      rankKey: typeof body.rankKey === 'string' ? body.rankKey : body.rankKey === null ? null : undefined,
    })

    if (!res.updated || !res.account) {
      return NextResponse.json({ error: 'not found' }, { status: 404 })
    }

    const a = res.account
    console.log('[DEBUG] ACCOUNT SAVED:', {
      id: a.id,
      username: a.username,
      passwordLength: a.password?.length,
    })
    const safe: AccountSummary = {
      id: a.id,
      username: a.username,
      rankKey: a.rankKey ?? null,
      createdAt: a.createdAt,
      lastUsedAt: a.lastUsedAt,
      updatedAt: a.updatedAt,
    }

    return NextResponse.json({ account: safe })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 400 })
  }
}

export async function DELETE(_: Request, ctx: { params: Promise<{ id: string }> }) {
  noStore()
  const { id } = await ctx.params
  try {
    const res = await deleteAccountTxt(id)
    if (!res.deleted) return NextResponse.json({ error: 'not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 400 })
  }
}
