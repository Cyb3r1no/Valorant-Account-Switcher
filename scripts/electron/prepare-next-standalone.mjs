import fs from 'node:fs'
import path from 'node:path'

function exists(p) {
  try {
    return fs.existsSync(p)
  } catch {
    return false
  }
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true })
}

function copyDir(src, dst) {
  ensureDir(dst)
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name)
    const to = path.join(dst, entry.name)
    if (entry.isDirectory()) copyDir(from, to)
    else if (entry.isFile()) fs.copyFileSync(from, to)
  }
}

function main() {
  const repoRoot = process.cwd()
  const standaloneDir = path.join(repoRoot, '.next', 'standalone')
  const staticDir = path.join(repoRoot, '.next', 'static')
  const publicDir = path.join(repoRoot, 'public')

  if (!exists(standaloneDir)) {
    throw new Error('Missing .next/standalone. Run `next build` first (next.config.mjs sets output=standalone).')
  }

  const targetStatic = path.join(standaloneDir, '.next', 'static')
  const targetPublic = path.join(standaloneDir, 'public')

  if (exists(staticDir)) {
    ensureDir(path.dirname(targetStatic))
    copyDir(staticDir, targetStatic)
  }

  if (exists(publicDir)) {
    copyDir(publicDir, targetPublic)
  }

  process.stdout.write('Prepared Next standalone bundle:\n')
  process.stdout.write(`- ${standaloneDir}\n`)
  process.stdout.write(`- copied static -> ${targetStatic}\n`)
  process.stdout.write(`- copied public -> ${targetPublic}\n`)
}

main()
