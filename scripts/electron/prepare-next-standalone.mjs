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

function rmDir(p) {
  if (exists(p)) {
    fs.rmSync(p, { recursive: true, force: true })
  }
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

function removeUnnecessaryFiles(dir) {
  const toRemove = [
    'docs',
    'scripts',
    '.next/cache',
    'node_modules/.cache',
    'pnpm-lock.yaml',
    'package-lock.json',
    'README.md',
    'tsconfig.json',
    'postcss.config.mjs',
    'components.json',
    'electron-builder.json',
    'next.config.mjs',
    // Source directories (already bundled in .next)
    'app',
    'components',
    'hooks',
    'lib',
    'styles',
  ]

  let removedCount = 0
  for (const name of toRemove) {
    const p = path.join(dir, name)
    if (exists(p)) {
      rmDir(p)
      removedCount++
      process.stdout.write(`  - removed ${name}\n`)
    }
  }

  // Remove log files
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.log')) {
      fs.unlinkSync(path.join(dir, entry.name))
      removedCount++
    }
  }

  return removedCount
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

  // Copy static assets
  if (exists(staticDir)) {
    ensureDir(path.dirname(targetStatic))
    copyDir(staticDir, targetStatic)
  }

  // Copy public assets
  if (exists(publicDir)) {
    copyDir(publicDir, targetPublic)
  }

  process.stdout.write('Prepared Next standalone bundle:\n')
  process.stdout.write(`- ${standaloneDir}\n`)
  process.stdout.write(`- copied static -> ${targetStatic}\n`)
  process.stdout.write(`- copied public -> ${targetPublic}\n`)

  // Clean unnecessary files to reduce bundle size
  process.stdout.write('\nCleaning unnecessary files:\n')
  const removed = removeUnnecessaryFiles(standaloneDir)
  process.stdout.write(`\nRemoved ${removed} unnecessary items\n`)
}

main()
