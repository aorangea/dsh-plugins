#!/usr/bin/env node
import { access, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const catalog = JSON.parse(await readFile(path.join(ROOT, 'catalog.json'), 'utf8'))
const raw = await readFile(path.join(ROOT, 'docs', 'index.json'), 'utf8')
const index = JSON.parse(raw)

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function localized(value) {
  return typeof value === 'string' || Boolean(value?.en)
}

assert(index.format === 1, 'format must be 1')
assert(localized(index.title), 'index title is invalid')
assert(Array.isArray(index.plugins) && index.plugins.length > 0, 'plugins must be non-empty')

for (const [key, category] of Object.entries(index.metadata?.categories ?? {})) {
  assert(localized(category.title), `category ${key} has no title`)
}
for (const [key, label] of Object.entries(index.metadata?.labels ?? {})) {
  assert(localized(label.title), `label ${key} has no title`)
}

const names = new Set()
for (const plugin of index.plugins) {
  assert(/^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u.test(plugin.name), `invalid package name ${plugin.name}`)
  assert(!names.has(plugin.name), `duplicate package name ${plugin.name}`)
  names.add(plugin.name)
  assert(localized(plugin.title) && localized(plugin.description), `${plugin.name}: missing localized display text`)
  assert(plugin.author === catalog.owner, `${plugin.name}: author mismatch`)
  assert(plugin.repository?.url === `https://github.com/${catalog.owner}/${plugin.name}`, `${plugin.name}: repository mismatch`)
  assert(plugin.homepage === `${plugin.repository.url}#readme`, `${plugin.name}: homepage mismatch`)
  assert(index.metadata.categories[plugin.metadata.category], `${plugin.name}: category not declared`)
  for (const label of plugin.metadata.labels) {
    assert(index.metadata.labels[label], `${plugin.name}: label ${label} not declared`)
  }
  assert(/^icons\/[^/]+\.svg$/u.test(plugin.icon) && !plugin.icon.includes('..'), `${plugin.name}: icon must be a relative docs/icons SVG`)
  const iconFile = path.join(ROOT, 'docs', plugin.icon)
  await access(iconFile)
  assert((await stat(iconFile)).size <= 32 * 1024, `${plugin.name}: icon too large`)
  assert(Array.isArray(plugin.versions) && plugin.versions.length > 0, `${plugin.name}: no versions`)
  for (const version of plugin.versions) {
    assert(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(version.version),
      `${plugin.name}: invalid version ${version.version}`)
    assert(Number.isInteger(version.publishTimestamp) && version.publishTimestamp > 0, `${plugin.name}: invalid publishTimestamp`)
    assert(version.source?.type === 'git' && /^[0-9a-f]{40}$/u.test(version.source.commit),
      `${plugin.name}: source must pin a 40-character commit SHA`)
    assert(version.source.url === `${plugin.repository.url}.git`, `${plugin.name}: source URL mismatch`)
    assert(version.engines?.dsh, `${plugin.name}: engines.dsh is missing`)
  }
}

for (const entry of catalog.plugins) {
  assert(names.has(entry.repo), `catalog plugin ${entry.repo} is missing from docs/index.json`)
}

let official = 'skipped'
if (process.env.DSH_PLUGIN_MARKET_INDEX) {
  const mod = await import(pathToFileURL(path.resolve(process.env.DSH_PLUGIN_MARKET_INDEX)).href)
  const parsed = mod.parseMarketIndex(JSON.parse(await readFile(path.resolve('docs', 'index.json'), 'utf8')), catalog.indexUrl)
  assert(parsed.plugins.length === index.plugins.length, 'official parser dropped plugins')
  official = `${parsed.plugins.length} plugins accepted`
}
console.log(`Validated ${index.plugins.length} plugins, ${index.plugins.length} relative icons; official parser: ${official}`)
