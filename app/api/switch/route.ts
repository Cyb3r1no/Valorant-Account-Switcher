import { NextResponse } from 'next/server'

import { createLogger } from '@/lib/riot-process-control.mjs'
import { switchAccount } from '@/lib/switch-engine.mjs'
import { loadAccountById, touchAccountLastUsed } from '@/lib/accounts-store.mjs'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: Request) {
  if (process.platform !== 'win32') {
    return NextResponse.json(
      { error: `Switching is only supported on Windows (current: ${process.platform})` },
      { status: 400 },
    )
  }

  const body: { accountId?: string } = await request.json().catch(() => ({}))
  const logger = createLogger({})

  if (!body.accountId) {
    return NextResponse.json({ error: 'accountId is required' }, { status: 400 })
  }
  const accountId = body.accountId

  const encoder = new TextEncoder()

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\n`))
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
      }

      ;(async () => {
        try {
          send('step', { message: 'Starting switch operation' })
          const account = await loadAccountById(accountId, { logger })
          if (!account) {
            throw new Error('Account not found')
          }
          console.log('[DEBUG] SWITCH ACCOUNT:', {
            id: account.id,
            username: account.username,
            passwordLength: account.password?.length,
          })
          if (!account.username || !account.password) {
            throw new Error('Missing credentials before switch')
          }
          const res = await switchAccount({
            accountId,
            logger,
            onProgress: (evt) => {
              if (evt.type === 'step') send('step', evt)
              else if (evt.type === 'error') send('error', evt)
              else send('done', evt)
            },
          })

          if (res.ok) {
            await touchAccountLastUsed(accountId, { logger })
          }

          send('result', {
            ...res,
            status: res.ok ? 'done' : 'error',
            step: res.ok ? 'done' : 'error',
          })
          controller.close()
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          logger.error('Switch API failed', { error: msg })
          send('error', { type: 'error', message: msg })
          controller.close()
        }
      })()
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, max-age=0',
      Connection: 'keep-alive',
    },
  })
}
