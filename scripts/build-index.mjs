#!/usr/bin/env node
import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CATALOG_PATH = path.join(ROOT, 'catalog.json')
const OUTPUT_PATH = path.join(ROOT, 'docs', 'index.json')
const API = 'https://api.github.com'
const MAX_ICON_BYTES = 32 * 1024
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u

const catalog = JSON.parse(await readFile(CATALOG_PATH, 'utf8'))
const token = process.env.GITHUB_TOKEN?.trim()
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'aorangea-dsh-plugin-index-builder',
  'X-GitHub-Api-Version': '2022-11-28',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function github(route) {
  let lastError
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const response = await fetch(`${API}${route}`, {
        headers,
        signal: AbortSignal.timeout(30_000),
      })
      const body = await response.text()
      if (!response.ok) {
        const error = new Error(`GitHub API ${response.status} for ${route}: ${body.slice(0, 400)}`)
        // Rate limiting and transient upstream failures are worth another attempt.
        if (response.status === 403 || response.status === 429 || response.status >= 500) {
          lastError = error
          await sleep(attempt * 1000)
          continue
        }
        throw error
      }
      return JSON.parse(body)
    } catch (error) {
      lastError = error
      if (attempt < 4) await sleep(attempt * 1000)
    }
  }
  throw lastError
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function localized(value, field) {
  assert(value?.en && typeof value.en === 'string', `${field} needs an English title`)
  assert(value?.zh && typeof value.zh === 'string', `${field} needs a Chinese title`)
  return { en: value.en, zh: value.zh }
}

async function buildPlugin(entry) {
  const repoUrl = `https://github.com/${catalog.owner}/${entry.repo}`
  const commit = await github(`/repos/${catalog.owner}/${entry.repo}/commits/${encodeURIComponent(catalog.branch)}`)
  const sha = commit.sha
  assert(/^[0-9a-f]{40}$/u.test(sha), `${entry.repo}: branch did not resolve to a commit SHA`)

  const manifestFile = await github(
    `/repos/${catalog.owner}/${entry.repo}/contents/package.json?ref=${encodeURIComponent(sha)}`,
  )
  assert(manifestFile.encoding === 'base64', `${entry.repo}: unexpected package.json encoding`)
  const manifest = JSON.parse(Buffer.from(manifestFile.content, 'base64').toString('utf8'))

  assert(manifest.name === entry.repo, `${entry.repo}: package name is ${manifest.name}`)
  assert(SEMVER.test(manifest.version), `${entry.repo}: invalid package version ${manifest.version}`)
  assert(manifest.private !== true, `${entry.repo}: package is marked private`)
  assert(manifest.dsh?.bundle?.patch, `${entry.repo}: package does not declare a DSH bundle patch`)
  assert(catalog.metadata.categories[entry.category], `${entry.repo}: undeclared category ${entry.category}`)
  for (const label of entry.labels) {
    assert(catalog.metadata.labels[label], `${entry.repo}: undeclared label ${label}`)
  }

  const iconPath = path.join(ROOT, 'docs', entry.icon)
  const iconStat = await stat(iconPath)
  assert(iconStat.isFile(), `${entry.icon}: icon is not a file`)
  assert(iconStat.size <= MAX_ICON_BYTES, `${entry.icon}: icon exceeds the inline icon limit`)
  assert(entry.icon.startsWith('icons/') && !entry.icon.includes('..'), `${entry.repo}: icon must stay in docs/icons`)

  const publishTimestamp = Math.floor(Date.parse(commit.commit.committer.date) / 1000)
  assert(Number.isFinite(publishTimestamp) && publishTimestamp > 0, `${entry.repo}: invalid commit timestamp`)

  const version = {
    version: manifest.version,
    publishTimestamp,
    source: {
      type: 'git',
      url: `https://github.com/${catalog.owner}/${entry.repo}.git`,
      commit: sha,
    },
    engines: {},
  }
  if (typeof manifest.engines?.dsh === 'string' && manifest.engines.dsh.trim()) {
    version.engines.dsh = manifest.engines.dsh.trim()
  }

  return {
    name: manifest.name,
    title: localized(entry.title, `${entry.repo}.title`),
    description: localized(entry.description, `${entry.repo}.description`),
    icon: entry.icon,
    author: catalog.owner,
    homepage: `${repoUrl}#readme`,
    repository: { url: repoUrl },
    metadata: {
      category: entry.category,
      keywords: [...new Set(entry.keywords.map((word) => word.trim()).filter(Boolean))],
      labels: [...new Set(entry.labels)],
    },
    versions: [version],
  }
}

assert(catalog.format === undefined, 'catalog.json is the source file; do not put a format field in it')
assert(catalog.owner && catalog.repository && catalog.branch, 'catalog needs owner, repository, and branch')
assert(catalog.indexUrl === `https://${catalog.owner.toLowerCase()}.github.io/${catalog.repository}/index.json`,
  'indexUrl must be the GitHub Pages URL for the catalog repository')

const plugins = []
for (const entry of catalog.plugins) {
  plugins.push(await buildPlugin(entry))
}
assert(new Set(plugins.map((plugin) => plugin.name)).size === plugins.length, 'duplicate plugin names')

const index = {
  format: 1,
  title: localized(catalog.title, 'title'),
  description: localized(catalog.description, 'description'),
  metadata: catalog.metadata,
  plugins,
}

await writeFile(OUTPUT_PATH, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
console.log(`Wrote ${plugins.length} plugins to ${path.relative(ROOT, OUTPUT_PATH)}`)
for (const plugin of plugins) {
  console.log(`  ${plugin.name}@${plugin.versions[0].version} @ ${plugin.versions[0].source.commit}`)
}
