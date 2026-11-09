import { byName } from './cache'
import { shortBranch } from './context'
import { CREATE_TIMEOUT_MS } from './limits'
import { ShortcutError } from './shortcut'
import type { OrcaProject } from './protocol'

export type OrcaRunner = (args: string[], timeoutMs?: number) => Promise<any>

const CLI_CANDIDATES = [
  process.env.ORCA_CLI,
  ...(process.platform === 'linux' ? ['orca-ide', 'orca'] : ['orca', 'orca-ide']),
  '/Applications/Orca.app/Contents/Resources/bin/orca',
  process.env.HOME ? `${process.env.HOME}/Applications/Orca.app/Contents/Resources/bin/orca` : undefined,
  '/usr/local/bin/orca',
  '/opt/homebrew/bin/orca'
].filter((c): c is string => Boolean(c))

let defaultRunner: OrcaRunner | null = null

export const runOrcaJson: OrcaRunner = async (args, timeoutMs) => {
  if (process.platform === 'win32') {
    throw new ShortcutError('unsupported_platform', 'This needs the orca command, which the plugin cannot run on Windows.')
  }
  defaultRunner ??= orcaRunner(CLI_CANDIDATES)
  return defaultRunner(args, timeoutMs)
}

class NotOrcaError extends Error {}

type ExecFailure = Error & { code?: unknown; killed?: boolean }

const PROBE_ARGS = ['status']

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'EACCES'
}

async function runOnce(cli: string, args: string[], timeoutMs: number): Promise<unknown> {
  const { execFile } = await import('node:child_process')
  const command = `orca ${args.slice(0, 2).join(' ')}`
  const { stdout, failure } = await new Promise<{ stdout: string; failure: ExecFailure | null }>((resolve) => {
    execFile(cli, [...args, '--json'], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, out, stderr) => {
      if (err && !err.killed && !isMissing(err)) {
        const tail = String(stderr ?? '').trim().slice(-300)
        err.message = `${command} exited with code ${err.code ?? '?'}${tail ? `: ${tail}` : ''}`
      }
      resolve({ stdout: String(out ?? ''), failure: err })
    })
  })
  if ((failure as { code?: unknown } | null)?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    throw new ShortcutError('orca_cli', `${command} printed more output than expected`)
  }
  if (failure?.killed) throw new ShortcutError('timeout', `${command} did not finish in ${timeoutMs / 1000} s`)
  if (isMissing(failure)) throw failure
  let data: { ok?: unknown; result?: unknown; error?: { code?: string; message?: string; data?: Record<string, unknown> } }
  try {
    data = JSON.parse(stdout)
  } catch {
    throw new NotOrcaError(failure?.message ?? `${cli} is not the Orca CLI (unreadable output)`)
  }
  if (!data || typeof data !== 'object' || typeof data.ok !== 'boolean') {
    throw new NotOrcaError(`${cli} is not the Orca CLI`)
  }
  if (!data.ok) {
    const code = data.error?.code ? ` (${data.error.code})` : ''
    throw new ShortcutError('orca_cli', `${data.error?.message ?? 'orca returned an error'}${code}`, {
      code: data.error?.code,
      data: data.error?.data
    })
  }
  return data.result
}

async function findOrca(candidates: readonly string[], probeMs: number): Promise<string> {
  let notOrca: NotOrcaError | null = null
  let timedOut: ShortcutError | null = null
  for (const cli of candidates) {
    try {
      await runOnce(cli, PROBE_ARGS, probeMs)
      return cli
    } catch (error) {
      if (error instanceof ShortcutError && error.code === 'orca_cli') return cli
      if (error instanceof ShortcutError && error.code === 'timeout') timedOut ??= error
      else if (error instanceof NotOrcaError) notOrca = error
      else if (!isMissing(error)) throw error
    }
  }
  if (timedOut) throw timedOut
  if (notOrca) throw new ShortcutError('orca_cli', `${notOrca.message}. Set ORCA_CLI to the Orca command's path if it lives elsewhere.`)
  throw new ShortcutError('orca_cli_missing', 'The orca command was not found. Set ORCA_CLI to its path.')
}

export const orcaRunner = (candidates: readonly string[], probeMs = 10_000): OrcaRunner => {
  let found: Promise<string> | null = null
  return async (args, timeoutMs = 10_000) => {
    const lookup = (found ??= findOrca(candidates, probeMs))
    lookup.catch(() => {
      if (found === lookup) found = null
    })
    const cli = await lookup
    try {
      return await runOnce(cli, args, timeoutMs)
    } catch (error) {
      if (isMissing(error)) found = null
      if (error instanceof ShortcutError) throw error
      throw new ShortcutError('orca_cli', error instanceof Error ? error.message : String(error))
    }
  }
}

export async function listProjects(run: OrcaRunner): Promise<OrcaProject[]> {
  const result = await run(['project', 'list'])
  return ((result?.projects ?? []) as { id: string; displayName?: string }[])
    .map((p) => ({ id: p.id, name: p.displayName ?? p.id }))
    .sort((a, b) => byName(a.name, b.name))
}

export interface WorktreePullRequest {
  url: string
  number: number | null
  title: string
}

export interface WorktreePullRequests {
  path: string
  branch: string
  displayName: string
  repo: string | null
  projectId: string | null
  base: string | null
  pullRequests: WorktreePullRequest[]
  currentPullRequest: WorktreePullRequest | null
}

export function repoFromUrl(url: string | null | undefined): string | null {
  const match = /^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/|$)/i.exec((url ?? '').trim())
  return match ? match[1].toLowerCase() : null
}

export function normalizePullRequestUrl(url: string): string {
  return url.trim().toLowerCase().replace(/\/+$/, '').replace(/^http:/, 'https:')
}

function repoFromProject(projectId: string | null | undefined): string | null {
  const match = /^github:([^/]+\/[^/]+)$/i.exec(projectId ?? '')
  return match ? match[1].toLowerCase() : null
}

function pullUrl(repo: string, number: number): string {
  return `https://github.com/${repo}/pull/${number}`
}

export async function listWorktreePullRequests(run: OrcaRunner): Promise<WorktreePullRequests[]> {
  const result = await run(['worktree', 'list', '--limit', '1000'])
  const rows = (result?.worktrees ?? []) as {
    path?: string
    branch?: string
    displayName?: string
    projectId?: string | null
    baseRef?: string | null
    linkedPR?: number | null
    linkedItems?: {
      provider?: string
      type?: string
      number?: number
      url?: string
      title?: string
      taskSourceContext?: unknown
      origins?: { kind?: string }[]
    }[]
  }[]
  return rows
    .filter((w) => typeof w.path === 'string')
    .map((w) => {
      const repo = repoFromProject(w.projectId)
      const byUrl = new Map<string, WorktreePullRequest>()
      const add = (url: string, number: number | null, title: string) => {
        const key = normalizePullRequestUrl(url)
        const known = byUrl.get(key)
        byUrl.set(key, { url: key, number: known?.number ?? number, title: known?.title || title })
      }
      const linkedPR = typeof w.linkedPR === 'number' ? w.linkedPR : null
      for (const item of w.linkedItems ?? []) {
        if (item.provider !== 'github' || item.type !== 'pr') continue
        const number = typeof item.number === 'number' ? item.number : null
        const own =
          linkedPR !== null
            ? number === linkedPR && !(repo && item.url && repoFromUrl(item.url) !== repo)
            : !item.taskSourceContext && !(item.origins ?? []).some((origin) => origin.kind === 'observed')
        if (!own) continue
        if (item.url) add(item.url, number, item.title ?? '')
        else if (repo && number !== null) add(pullUrl(repo, number), number, item.title ?? '')
      }
      if (repo && linkedPR !== null) add(pullUrl(repo, linkedPR), linkedPR, '')
      const pullRequests = [...byUrl.values()]
      const current =
        linkedPR !== null
          ? (pullRequests.find((pr) => pr.number === linkedPR) ?? null)
          : pullRequests.length === 1
            ? pullRequests[0]
            : null
      return {
        path: w.path as string,
        branch: shortBranch(w.branch),
        displayName: w.displayName ?? '',
        repo,
        projectId: w.projectId ?? null,
        base: w.baseRef ? w.baseRef.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, '') : null,
        pullRequests,
        currentPullRequest: current
      }
    })
}

export async function openBrowserTab(run: OrcaRunner, url: string): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ShortcutError('invalid_url', `Not a URL: ${url}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new ShortcutError('invalid_url', `Not a web URL: ${url}`)
  await run(['tab', 'create', '--url', parsed.href, '--worktree', 'active'])
}

const PLUGIN_ID = 'shortcut-for-orca'
const PANEL_ID = 'shortcut'

export async function openOwnPanel(run: OrcaRunner): Promise<void> {
  const listed = await run(['plugin', 'list'])
  const plugins = ((listed?.plugins ?? []) as { pluginKey?: string; status?: string; isDev?: boolean }[]).filter((p) =>
    p.pluginKey?.endsWith(`.${PLUGIN_ID}`)
  )
  const running = plugins.filter((p) => p.status === 'running')
  const own = running.length > 1 ? (running.find((p) => p.isDev) ?? running[0]) : (running[0] ?? plugins[0])
  if (!own?.pluginKey) throw new ShortcutError('orca_cli', 'This plugin is not in orca plugin list')
  await run(['plugin', 'open', own.pluginKey, '--panel', PANEL_ID])
}

export interface CreateWorktreeOptions {
  projectId: string
  name: string
  agent: string | null
  prompt: string
  comment: string
  activate: boolean
  retryLaunch?: string
}

export function createWorktreeArgs(o: CreateWorktreeOptions): string[] {
  const args = ['worktree', 'create', '--project', o.projectId, '--name', o.name, '--no-parent', '--comment', o.comment]
  if (o.agent) args.push('--agent', o.agent, `--prompt=${o.prompt}`)
  if (o.activate) args.push('--activate')
  if (o.retryLaunch) args.push('--retry-launch', o.retryLaunch)
  return args
}

export interface CreatedWorktree {
  displayName: string | null
  branch: string | null
  warning: string | null
}


export async function createWorktree(run: OrcaRunner, o: CreateWorktreeOptions): Promise<CreatedWorktree> {
  let result: any
  try {
    result = await run(createWorktreeArgs(o), CREATE_TIMEOUT_MS)
  } catch (error) {
    const cli = error instanceof ShortcutError ? error.cli : undefined
    const operationId = cli?.data?.operationId
    if (!o.retryLaunch && cli?.code === 'agent_session_operation_unknown' && cli.data?.retrySafe === true && typeof operationId === 'string') {
      return createWorktree(run, { ...o, retryLaunch: operationId })
    }
    if (cli?.code === 'agent_session_operation_unknown') {
      throw new ShortcutError('launch_unknown', 'Orca could not confirm whether the workspace and agent started.', cli)
    }
    throw error
  }
  const wt = result?.worktree ?? null
  return {
    displayName: (wt?.displayName ?? null) as string | null,
    branch: wt?.branch ? shortBranch(wt.branch) : null,
    warning: typeof result?.warning === 'string' && result.warning.trim() ? result.warning.trim() : null
  }
}
