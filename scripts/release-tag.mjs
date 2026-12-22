// Run by .github/workflows/release.yml with the npm release tag, e.g. @avasapp/agent-bridge@1.2.3.
// Pushes the plain 1.2.3 tag on the same commit and creates the GitHub release. Safe to run again.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** The version in an npm release tag. */
export function versionOf(tag) {
  const version = /^@avasapp\/agent-bridge@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)?.[1]
  if (!version) throw new Error(`"${tag}" is not an @avasapp/agent-bridge@X.Y.Z tag`)
  return version
}

/** The body of a version's section in CHANGELOG.md. */
export function notesFor(changelog, version) {
  const lines = changelog.split(/\r?\n/)
  const from = lines.indexOf(`## ${version}`)
  if (from === -1) throw new Error(`CHANGELOG.md has no "## ${version}" section`)
  const next = lines.findIndex((line, i) => i > from && line.startsWith('## '))
  return lines.slice(from + 1, next === -1 ? undefined : next).join('\n').trim()
}

/** The commit a tag in `git ls-remote --tags` output points at. */
export function remoteCommit(lsRemote, tag) {
  const refs = new Map(lsRemote.split('\n').map((line) => line.split('\t').reverse()))
  return refs.get(`refs/tags/${tag}^{}`) ?? refs.get(`refs/tags/${tag}`)
}

function main(tag) {
  const root = resolve(import.meta.dirname, '..')
  const run = (cmd, args, options) =>
    execFileSync(cmd, args, { cwd: root, encoding: 'utf8', ...options })?.trim()
  const version = versionOf(tag)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  if (pkg !== version) throw new Error(`${tag} is on a commit whose package.json says ${pkg}`)
  const notes = notesFor(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version)

  const head = run('git', ['rev-parse', 'HEAD'])
  const there = remoteCommit(run('git', ['ls-remote', '--tags', 'origin']), version)
  if (there && there !== head) throw new Error(`Tag ${version} is already on ${there}, not ${head}`)
  if (!there) run('git', ['push', 'origin', `HEAD:refs/tags/${version}`])

  const releases = JSON.parse(run('gh', ['release', 'list', '--limit', '100', '--json', 'tagName']))
  if (releases.some((r) => r.tagName === tag)) return
  const pre = version.includes('-') ? ['--prerelease'] : []
  run('gh', ['release', 'create', tag, '--verify-tag', '--title', tag, '--notes-file', '-', ...pre], { input: notes })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv[2] ?? '')
