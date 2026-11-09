import { assert, test } from 'orca/testing'
import { createWorktree, createWorktreeArgs, listWorktreePullRequests, orcaRunner } from './orca-cli'
import { ShortcutError } from './shortcut'

async function script(body: string): Promise<string> {
  const { mkdtemp, writeFile, chmod } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const file = join(await mkdtemp(join(tmpdir(), 'orca-shortcut-test-')), 'orca')
  await writeFile(file, `#!/bin/sh\n${body}\n`)
  await chmod(file, 0o755)
  return file
}

test('returns result and falls back past a missing executable', async () => {
  const cli = await script(`echo '{"ok":true,"result":{"args":"'"$*"'"}}'`)
  const run = orcaRunner(['/nonexistent/orca', cli])
  assert.deepEqual(await run(['project', 'list']), { args: 'project list --json' })
})

test('reports an ok:false reply with its code even on a non-zero exit', async () => {
  const cli = await script(`echo '{"ok":false,"error":{"code":"invalid_argument","message":"bad project"}}'; exit 1`)
  await assert.rejects(orcaRunner([cli])(['worktree', 'create']), (e: { code?: string; message?: string }) => {
    return e.code === 'orca_cli' && e.message === 'bad project (invalid_argument)'
  })
})

const STATUS_OK = `if [ "$1" = status ]; then echo '{"ok":true,"result":{}}'; exit 0; fi`

test('a run killed after partial output is a timeout', async () => {
  const cli = await script(`${STATUS_OK}\nprintf '{"ok":tr'; sleep 5`)
  await assert.rejects(orcaRunner([cli])(['worktree', 'create'], 300), (e: { code?: string }) => e.code === 'timeout')
})

test('unreadable output is an orca_cli error', async () => {
  const cli = await script(`echo 'not json'`)
  await assert.rejects(orcaRunner([cli])(['project', 'list']), (e: { code?: string }) => e.code === 'orca_cli')
})

test('a missing orca command has its own error', async () => {
  await assert.rejects(orcaRunner(['/nonexistent/orca'])(['project', 'list']), (e: { code?: string }) => e.code === 'orca_cli_missing')
})

test('a failed run reports stderr, never the prompt argument', async () => {
  const cli = await script(`echo 'boom on stderr' >&2; exit 3`)
  await assert.rejects(orcaRunner([cli])(['worktree', 'create', '--prompt', 'SECRET STORY TEXT']), (e: { code?: string; message?: string }) => {
    return e.code === 'orca_cli' && !e.message!.includes('SECRET') && e.message!.includes('boom on stderr') && e.message!.includes('code 3')
  })
})

const BASE = { projectId: 'p', name: 'sc-1-x', agent: 'claude', prompt: 'P', comment: 'C', activate: false }
const lost = (data: Record<string, unknown>) =>
  new ShortcutError('orca_cli', 'lost', { code: 'agent_session_operation_unknown', data })

test('a lost launch reply is retried once with --retry-launch', async () => {
  const calls: string[][] = []
  const created = await createWorktree(async (args) => {
    calls.push(args)
    if (calls.length === 1) throw lost({ operationId: 'op-1', retrySafe: true })
    return { worktree: { identity: { key: 'k' }, displayName: 'sc-1-x', branch: 'refs/heads/sc-1-x', path: '/w' }, warning: 'setup hook skipped' }
  }, BASE)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].slice(-2), ['--retry-launch', 'op-1'])
  assert.equal(created.warning, 'setup hook skipped')
  assert.equal(created.branch, 'sc-1-x')
})

test('an unsafe or repeated lost reply is never relaunched', async () => {
  let count = 0
  await assert.rejects(
    createWorktree(async () => {
      count += 1
      throw lost({ retrySafe: false })
    }, BASE),
    (e: { code?: string }) => e.code === 'launch_unknown'
  )
  assert.equal(count, 1)
  count = 0
  await assert.rejects(
    createWorktree(async () => {
      count += 1
      throw lost({ operationId: 'op-1', retrySafe: true })
    }, BASE),
    (e: { code?: string }) => e.code === 'launch_unknown'
  )
  assert.equal(count, 2)
})

test('identifies the Orca command once with a read-only probe', async () => {
  const { mkdtemp, readFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const log = join(await mkdtemp(join(tmpdir(), 'orca-shortcut-log-')), 'calls')
  const cli = await script(`echo "$1" >> '${log}'; echo '{"ok":true,"result":{}}'`)
  const run = orcaRunner([cli])
  await run(['project', 'list'])
  await run(['worktree', 'list'])
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['status', 'project', 'worktree'])
})

test('never re-runs a command through another candidate after unreadable output', async () => {
  const { mkdtemp, readFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const log = join(await mkdtemp(join(tmpdir(), 'orca-shortcut-log-')), 'calls')
  const crashing = await script(`${STATUS_OK}\necho "$1" >> '${log}'; echo 'Segmentation fault'`)
  const other = await script(`echo "other $1" >> '${log}'; echo '{"ok":true,"result":{}}'`)
  await assert.rejects(orcaRunner([crashing, other])(['worktree', 'create']), (e: { code?: string }) => e.code === 'orca_cli')
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['worktree'])
})

test('a non-Orca command named orca is skipped for the next candidate', async () => {
  const screenReader = await script(`echo 'Screen reader starting' >&2; exit 2`)
  const orca = await script(`echo '{"ok":true,"result":{"from":"orca-ide"}}'`)
  assert.deepEqual(await orcaRunner([screenReader, orca])(['project', 'list']), { from: 'orca-ide' })
  const notJson = await script(`echo 'hello'`)
  assert.deepEqual(await orcaRunner([notJson, orca])(['project', 'list']), { from: 'orca-ide' })
})

test('a candidate that hangs is skipped for the next one', async () => {
  const hanging = await script('exec sleep 5')
  const orca = await script(`echo '{"ok":true,"result":{"from":"orca"}}'`)
  assert.deepEqual(await orcaRunner([hanging, orca], 300)(['project', 'list']), { from: 'orca' })
  await assert.rejects(orcaRunner([hanging], 300)(['project', 'list']), (e: { code?: string }) => e.code === 'timeout')
})

test("only a workspace's own pull requests count, not ones seen in its terminals or attached as tasks", async () => {
  const pr = (number: number, extra: Record<string, unknown> = {}) => ({ provider: 'github', type: 'pr', number, title: `PR ${number} [sc-${number}]`, ...extra })
  const rows = await listWorktreePullRequests(async () => ({
    worktrees: [
      { path: '/a', branch: 'refs/heads/a', projectId: 'github:acme/api', linkedPR: 2, linkedItems: [pr(1, { taskSourceContext: { kind: 'task-source' } }), pr(2, { origins: [{ kind: 'observed' }] })] },
      { path: '/b', branch: 'refs/heads/b', projectId: 'github:acme/api', linkedPR: null, linkedItems: [pr(3, { origins: [{ kind: 'observed' }] }), pr(4, { taskSourceContext: {} })] },
      { path: '/c', branch: 'refs/heads/c', projectId: 'github:acme/api', linkedPR: null, linkedItems: [pr(5)] }
    ]
  }))
  assert.deepEqual(rows.map((r) => r.pullRequests.map((p) => p.number)), [[2], [], [5]])
  assert.deepEqual(rows.map((r) => r.currentPullRequest?.number ?? null), [2, null, 5])
})

test("a linked pull request number from another repository is not the workspace's", async () => {
  const rows = await listWorktreePullRequests(async () => ({
    worktrees: [
      {
        path: '/a',
        branch: 'refs/heads/a',
        projectId: 'github:acme/api',
        linkedPR: 7,
        linkedItems: [{ provider: 'github', type: 'pr', number: 7, url: 'https://github.com/other/web/pull/7', title: 'Other [sc-9]', origins: [{ kind: 'observed' }] }]
      }
    ]
  }))
  assert.deepEqual(rows[0].currentPullRequest, { url: 'https://github.com/acme/api/pull/7', number: 7, title: '' })
})

test('instructions that start with dashes stay the prompt value', () => {
  const args = createWorktreeArgs({ ...BASE, prompt: '--- notes\nWork on it' })
  assert.ok(args.includes('--prompt=--- notes\nWork on it'))
})
