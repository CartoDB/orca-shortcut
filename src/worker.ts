import { ttlCache, ttlMap } from './cache'
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import { buildLaunchPrompt, shortBranch, storyIdFromBranch, storyIdsFromText, storyRefs, workspaceNameFor } from './context'
import {
  createWorktree,
  listProjects,
  listWorktreePullRequests,
  normalizePullRequestUrl,
  openBrowserTab,
  openOwnPanel,
  runOrcaJson,
  type CreateWorktreeOptions,
  type OrcaRunner,
  repoFromUrl,
  type WorktreePullRequest,
  type WorktreePullRequests
} from './orca-cli'
import { defaultViews, OPEN_REQUEST_KEY, readErrorCode, VIEWS_KEY, tagErrorCode, type ConnectionStatus, type LinkedWorkspace, type StoryCodeRefs, type WorkspaceStory } from './protocol'
import { copyToClipboard } from './clipboard'
import { ShortcutClient, ShortcutError, type StoryDetail, type WorkspaceMember } from './shortcut'

function isStoryDetail(value: unknown, id: number): value is StoryDetail {
  return typeof value === 'object' && value !== null && (value as StoryDetail).id === id && Array.isArray((value as StoryDetail).comments)
}

const TOKEN = 'apiToken'
const LINKS = 'links'
const IGNORED = 'ignoredMatches'
const STATUS_ITEM = 'story'
const STATUS_REFRESH_MS = 5 * 60_000
const WORKTREE_CACHE_MS = 15_000
const PROJECT_CACHE_MS = 30_000
const STORY_CACHE_MS = 60_000
const MAX_RELOADED_STORIES = 300
const AGENT_ENV_BUDGET_MS = 1_500
const JUST_FETCHED_MS = 2_000
const REFRESH_AFTER_WRITE_MS = 8_000

let refreshTimer: ReturnType<typeof setInterval> | null = null

export function deactivate(): void {
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = null
}

type Links = Record<string, { storyId: number }>

let fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args)
let orcaRun: OrcaRunner = runOrcaJson

export function setFetch(impl: typeof fetch): void {
  fetchImpl = impl
}

export function setOrcaRunner(runner: OrcaRunner): void {
  orcaRun = runner
}

function errorParts(error: unknown): { errorCode: string; errorDetail: string } {
  const code = (error as { code?: unknown })?.code
  return {
    errorCode: typeof code === 'string' ? code : 'unknown',
    errorDetail: error instanceof Error ? error.message : String(error)
  }
}

async function stringSetting(orca: OrcaWorkerApi, key: string): Promise<string | null> {
  const value = await orca.settings.get(key)
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

const MAYBE_WRITTEN = ['shortcut_timeout', 'network', 'http_error']
const CONNECT_FIRST = 'Connect Shortcut in its sidebar panel first.'

function requireText(text: string): void {
  if (!text.trim()) throw new ShortcutError('empty_comment', 'Empty comment')
}

function storyLine(story: { id: number; stateName: string; name: string }): string {
  return `sc-${story.id} [${story.stateName}] ${story.name}`
}

export default function activate(orca: OrcaWorkerApi): void {
  const handle = ((name: string, handler: (input: unknown, context: PanelRequestContext) => unknown) =>
    orca.panels.handle(name as never, async (input: unknown, context: PanelRequestContext) => {
      try {
        return await handler(input, context)
      } catch (error) {
        const { code, message } = readErrorCode(error)
        if (!code) throw error
        throw Object.assign(new Error(tagErrorCode(code, message)), { code })
      }
    })) as typeof orca.panels.handle
  type ClientEntry = { token: string; client: ShortcutClient; me: Promise<WorkspaceMember> | null }
  let cached: ClientEntry | null = null
  let currentBranch: string | null = null
  let currentDisplayName: string | null = null
  let statusShown = false
  const starting = new Set<number>()

  let cacheToken: string | null = null

  async function client(): Promise<ShortcutClient> {
    const token = await orca.secrets.get(TOKEN)
    if (!token) throw new ShortcutError('not_configured', 'No Shortcut API token saved')
    let entry = cached
    if (!entry || entry.token !== token) {
      if (cacheToken !== null && cacheToken !== token) forgetStories()
      cacheToken = token
      cached = entry = { token, client: new ShortcutClient(token, fetchImpl), me: null }
      void memberOf(entry).catch(() => undefined)
    }
    return entry.client
  }

  function memberOf(entry: ClientEntry): Promise<WorkspaceMember> {
    if (!entry.me) {
      const pending = entry.client.currentMember()
      entry.me = pending
      pending.catch((error) => {
        if (entry.me !== pending) return
        if (errorParts(error).errorCode === 'unauthorized') {
          if (cached === entry) cached = null
        } else {
          entry.me = null
        }
      })
    }
    return entry.me
  }

  async function me(): Promise<WorkspaceMember> {
    const c = await client()
    return cached?.client === c ? memberOf(cached) : c.currentMember()
  }

  async function status(): Promise<ConnectionStatus> {
    if (!(await hasToken())) return { configured: false, user: null }
    try {
      return { configured: true, user: await me() }
    } catch (error) {
      const parts = errorParts(error)
      return { configured: parts.errorCode !== 'unauthorized', user: null, ...parts }
    }
  }

  function storedRecord<T>(key: string) {
    let writes: Promise<unknown> = Promise.resolve()
    const get = async (): Promise<Record<string, T>> => {
      const value = await orca.storage.get(key)
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as unknown as Record<string, T>) : {}
    }
    const mutate = (change: (current: Record<string, T>) => Record<string, T>): Promise<void> => {
      const write = writes.then(async () => orca.storage.set(key, change(await get()) as never))
      writes = write.catch(() => undefined)
      return write
    }
    return { get, mutate }
  }

  const { get: links, mutate: mutateLinks } = storedRecord<{ storyId: number }>(LINKS)
  const { get: ignoredMatches, mutate: mutateIgnored } = storedRecord<number[]>(IGNORED)

  type Ignored = Record<string, number[]>

  function idsFor(all: Ignored, branch: string): number[] {
    return Object.hasOwn(all, branch) && Array.isArray(all[branch]) ? all[branch] : []
  }

  function isIgnored(all: Ignored, branch: string, storyId: number): boolean {
    return idsFor(all, branch).includes(storyId)
  }

  function manualLink(all: Links, key: string): WorkspaceStory | null {
    const linked = Object.hasOwn(all, key) ? all[key] : undefined
    return linked && typeof linked.storyId === 'number' ? { storyId: linked.storyId, source: 'link' } : null
  }

  function linkedStory(key: string, all: Links, ignored: Ignored): WorkspaceStory | null {
    const linked = manualLink(all, key)
    if (linked) return linked
    const fromBranch = storyIdFromBranch(key)
    if (!fromBranch || isIgnored(ignored, key, fromBranch)) return null
    return { storyId: fromBranch, source: 'branch' }
  }

  const worktrees = ttlCache(WORKTREE_CACHE_MS, () => listWorktreePullRequests(orcaRun))
  const stories = ttlMap(STORY_CACHE_MS, async (id: number) => (await client()).getStory(id))

  function forgetStories(): void {
    stories.clear()
    worktrees.clear()
  }

  async function storyStatus(id: number): Promise<'exists' | 'missing' | 'unknown'> {
    try {
      await stories.get(id)
      return 'exists'
    } catch (error) {
      return errorParts(error).errorCode === 'not_found' ? 'missing' : 'unknown'
    }
  }

  function findWorktree(worktrees: WorktreePullRequests[], branch: string, displayName: string | null): WorktreePullRequests | null {
    const sameBranch = worktrees.filter((w) => w.branch === branch)
    if (sameBranch.length <= 1) return sameBranch[0] ?? null
    const named = sameBranch.filter((w) => w.displayName === displayName)
    return named.length === 1 ? named[0] : null
  }

  async function currentWorkspaceStory(branch: string | null, displayName: string | null): Promise<WorkspaceStory | null> {
    const key = shortBranch(branch)
    if (!key) return null
    const [all, ignored] = await Promise.all([links(), ignoredMatches()])
    const linked = manualLink(all, key)
    if (linked) return linked
    const rawBranchId = storyIdFromBranch(key)
    const branchId = rawBranchId !== null && !isIgnored(ignored, key, rawBranchId) ? rawBranchId : null
    const branchCheck = branchId !== null ? storyStatus(branchId) : Promise.resolve('missing' as const)
    const pr = await worktrees.get().then(
      (all) => findWorktree(all, key, displayName)?.currentPullRequest ?? null,
      (error): WorktreePullRequest | null => {
        logUnlessUnsupported('workspace story', error)
        return null
      }
    )
    const titleIds = storyIdsFromText(pr?.title).filter((id) => !isIgnored(ignored, key, id))
    const candidates = titleIds.filter((id) => id !== branchId)
    const [branchStatus, ...titleStatuses] = await Promise.all([branchCheck, ...candidates.map((id) => storyStatus(id))])
    const prIds = candidates.filter((_, i) => titleStatuses[i] === 'exists')
    const viaPr = pr?.number !== null && pr?.number !== undefined ? { pullRequest: pr.number } : {}
    if (branchId !== null && branchStatus !== 'missing') {
      const mentioned = titleIds.includes(branchId)
      return {
        storyId: branchId,
        source: mentioned ? 'pr' : 'branch',
        ...(mentioned ? viaPr : {}),
        ...(prIds.length ? { otherStoryIds: prIds } : {})
      }
    }
    if (prIds.length > 0) {
      return { storyId: prIds[0], source: 'pr', ...viaPr, ...(prIds.length > 1 ? { otherStoryIds: prIds.slice(1) } : {}) }
    }
    return null
  }

  function hasToken(): Promise<boolean> {
    return orca.secrets.get(TOKEN).then(Boolean)
  }

  function logError(context: string, error: unknown): void {
    orca.log(`${context}: ${errorParts(error).errorDetail}`)
  }

  function logUnlessUnsupported(context: string, error: unknown): void {
    const parts = errorParts(error)
    if (parts.errorCode !== 'unsupported_platform') logError(context, error)
  }

  let statusSeq = 0
  let statusStoryIds: number[] = []
  let statusDrawn: number | null = null

  async function localStoryId(branch: string | null): Promise<number | null> {
    const key = shortBranch(branch)
    if (!key) return null
    const [all, ignored] = await Promise.all([links(), ignoredMatches()])
    return linkedStory(key, all, ignored)?.storyId ?? null
  }

  async function updateStatusBar(): Promise<void> {
    const seq = ++statusSeq
    try {
      const token = await hasToken()
      const early = token ? await localStoryId(currentBranch) : null
      if (seq !== statusSeq) return
      if (early !== null && !stories.peek(early) && statusDrawn !== early) {
        statusDrawn = early
        await orca.host.call('statusBar.update', { id: STATUS_ITEM, visible: true, text: `sc-${early}`, tooltip: `sc-${early} (Shortcut story)`, tone: 'neutral' })
      }
      const linked = token ? await currentWorkspaceStory(currentBranch, currentDisplayName) : null
      if (seq !== statusSeq) return
      statusStoryIds = linked ? [linked.storyId, ...(linked.otherStoryIds ?? [])] : []
      if (!linked) {
        statusDrawn = null
        await orca.host.call('statusBar.update', { id: STATUS_ITEM, visible: false })
        return
      }
      const label = `sc-${linked.storyId}`
      const others = linked.otherStoryIds ?? []
      const more = others.length ? ` +${others.length}` : ''
      const alsoTip = others.length ? ` (also ${storyRefs(others)})` : ''
      const draw = (story: StoryDetail | null) => {
        statusDrawn = linked.storyId
        return orca.host.call('statusBar.update', {
          id: STATUS_ITEM,
          visible: true,
          text: story ? `${label} · ${story.stateName}${more}` : `${label}${more}`,
          tooltip: (story ? `${label}: ${story.name}` : `${label} (Shortcut story)`) + alsoTip,
          tone: story?.stateType === 'started' ? 'accent' : story?.stateType === 'done' ? 'success' : 'neutral'
        })
      }
      if (!stories.peek(linked.storyId) && statusDrawn !== linked.storyId) await draw(null)
      let story: StoryDetail | null = null
      try {
        story = await stories.get(linked.storyId)
      } catch (error) {
        logError('status bar', error)
      }
      if (seq !== statusSeq) return
      await draw(story)
    } catch (error) {
      logError('status bar', error)
    }
  }

  function invalidateStory(id: number): void {
    stories.delete(id)
    orca.panels.post('shortcut.storyChanged', { id })
    if (statusStoryIds.includes(id)) void updateStatusBar()
  }

  function replaceStory(story: StoryDetail): void {
    stories.set(story.id, story)
    orca.panels.post('shortcut.storyChanged', { id: story.id })
    if (statusStoryIds.includes(story.id)) void updateStatusBar()
  }

  async function storyChanged(id: number): Promise<{ story: StoryDetail | null }> {
    invalidateStory(id)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), REFRESH_AFTER_WRITE_MS)
    })
    try {
      return { story: await Promise.race([stories.get(id), late]) }
    } catch (error) {
      logError(`refresh sc-${id} after a change`, error)
      return { story: null }
    } finally {
      clearTimeout(timer)
    }
  }

  async function migrateListQuery(): Promise<void> {
    const legacy = await stringSetting(orca, 'mineQuery')
    if (!legacy || legacy === 'owner:{me} !is:done !is:archived' || (await orca.storage.get(VIEWS_KEY)) != null) return
    await orca.storage.set(
      VIEWS_KEY,
      defaultViews(null).map((v) => ({ ...v, query: legacy }))
    )
  }

  deactivate()
  refreshTimer = setInterval(() => {
    if (currentBranch) void updateStatusBar()
  }, STATUS_REFRESH_MS)
  refreshTimer.unref?.()
  void migrateListQuery().catch((error) => logError('move the list query setting into a view', error))
  void hasToken()
    .then((has) => (has ? client().then((c) => c.warm()) : undefined))
    .catch(() => undefined)

  orca.events.on('workspace.changed', ({ context }) => {
    const next = context ? shortBranch(context.branch) : null
    const nextName = context?.displayName ?? null
    if (next === currentBranch && nextName === currentDisplayName && statusShown) return
    currentBranch = next
    currentDisplayName = nextName
    statusShown = true
    return updateStatusBar()
  })

  handle('shortcut.status', () => status())

  handle('shortcut.connect', async ({ token }) => {
    const trimmed = token.trim()
    if (!trimmed) throw new ShortcutError('invalid_token', 'Empty token')
    await new ShortcutClient(trimmed, fetchImpl).currentMember()
    try {
      await orca.secrets.set(TOKEN, trimmed)
    } catch (error) {
      throw new ShortcutError('secrets_unavailable', errorParts(error).errorDetail)
    }
    return resetSession()
  })

  handle('shortcut.disconnect', async () => {
    await orca.secrets.delete(TOKEN)
    return resetSession()
  })

  function resetSession(): Promise<ConnectionStatus> {
    cached = null
    forgetStories()
    void updateStatusBar()
    return status()
  }

  handle('shortcut.stories', async ({ query, next, size }) => {
    const limit = await orca.settings.get('limit')
    const q = query.trim()
    if (!q) return { stories: [], total: 0, next: null }
    const pageSize = typeof limit === 'number' ? limit : 25
    const c = await client()
    const first = await c.searchStories(q, pageSize, next)
    const wanted = typeof size === 'number' ? Math.min(size, MAX_RELOADED_STORIES) : 0
    const stories = [...first.stories]
    let { next: more, total } = first
    while (more && stories.length < wanted) {
      const page = await c.searchStories(q, pageSize, more)
      const seen = new Set(stories.map((s) => s.id))
      stories.push(...page.stories.filter((s) => !seen.has(s.id)))
      more = page.next
      total = page.total
      if (page.stories.length === 0) break
    }
    return { stories, total, next: more }
  })

  handle('shortcut.story', async ({ id, fresh }) => {
    void worktrees.get().catch(() => undefined)
    const story = await stories.get(id, fresh ? 0 : JUST_FETCHED_MS)
    if (statusStoryIds.includes(id)) void updateStatusBar()
    return story
  })

  type Landed = { on: string[]; check: (story: StoryDetail) => boolean | Promise<boolean> }

  async function written(id: number, write: (c: ShortcutClient) => Promise<unknown>, landed?: Landed): Promise<{ story: StoryDetail | null }> {
    const c = await client()
    try {
      const result = await write(c)
      if (isStoryDetail(result, id)) {
        replaceStory(result)
        return { story: result }
      }
    } catch (error) {
      const recovered =
        landed?.on.includes(errorParts(error).errorCode) &&
        (await c
          .getStory(id)
          .then((story) => landed.check(story))
          .catch(() => false))
      if (!recovered) {
        invalidateStory(id)
        throw error
      }
    }
    return storyChanged(id)
  }

  handle('shortcut.setState', ({ id, stateId }) => written(id, (c) => c.updateStory(id, { workflow_state_id: stateId })))

  handle('shortcut.assignToMe', async ({ id }) => {
    const user = await me()
    return written(id, (c) => c.changeOwners(id, [user.id], []))
  })

  handle('shortcut.comment', async ({ id, text }) => {
    const body = text.trim()
    requireText(body)
    const since = Date.now()
    const earlier = new Set((stories.peek(id)?.comments ?? []).map((comment) => comment.id))
    return written(
      id,
      (c) => c.addComment(id, body),
      {
        on: MAYBE_WRITTEN,
        check: async (story) => {
          const user = await me()
          return story.comments.some(
            (comment) => !earlier.has(comment.id) && comment.authorId === user.id && comment.text === body && Date.parse(comment.createdAt) >= since - 60_000
          )
        }
      }
    )
  })

  handle('shortcut.members', async () => ({ members: await (await client()).listMembers() }))

  handle('shortcut.epics', async () => ({ epics: await (await client()).listOpenEpics() }))

  handle('shortcut.editStory', ({ id, description, addOwner, removeOwner, requesterId, epicId }) =>
    written(id, async (c) => {
      if (description) await c.replaceDescription(id, description.from, description.to)
      const fields: { requested_by_id?: string; epic_id?: number | null } = {}
      if (requesterId) fields.requested_by_id = requesterId
      if (epicId !== undefined) fields.epic_id = epicId
      const updated = Object.keys(fields).length > 0 ? await c.updateStory(id, fields) : null
      if (!addOwner && !removeOwner) return updated
      await c.changeOwners(id, addOwner ? [addOwner] : [], removeOwner ? [removeOwner] : [])
      return null
    })
  )

  handle('shortcut.editComment', async ({ id, commentId, from, to }) => {
    requireText(to)
    return written(id, (c) => c.editComment(id, commentId, from, to.trim()))
  })

  handle('shortcut.deleteComment', ({ id, commentId }) =>
    written(id, (c) => c.deleteComment(id, commentId), {
      on: ['not_found', ...MAYBE_WRITTEN],
      check: (story) => !story.comments.some((comment) => comment.id === commentId)
    })
  )

  handle('shortcut.startsInProgress', () => ({ storyIds: [...starting] }))

  handle('shortcut.setTask', ({ id, taskId, complete }) => written(id, (c) => c.setTaskComplete(id, taskId, complete)))

  async function storyForWorkspace(workspaceId: string): Promise<{ id: number; url: string | null } | null> {
    const { workspaces } = await orca.host.call('workspace.list', {})
    const id = await localStoryId(workspaces.find((w) => w.id === workspaceId)?.branch ?? null)
    if (id === null) return null
    return { id, url: stories.peek(id)?.url ?? (await client()).storyUrl(id) }
  }

  orca.hooks.on('agent.launch.before', async (event, next) => {
    if (!event.workspaceId || (await orca.settings.get('agentStoryEnv')) === false || !(await hasToken())) return next()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), AGENT_ENV_BUDGET_MS)
    })
    try {
      const found = await Promise.race([storyForWorkspace(event.workspaceId), late])
      if (found === 'late') orca.log(`agent launch: finding the story of ${event.workspaceId} took over ${AGENT_ENV_BUDGET_MS} ms; started without it`)
      if (!found || found === 'late') return next()
      return next({ ...event, env: { SHORTCUT_STORY_ID: String(found.id), ...(found.url ? { SHORTCUT_STORY_URL: found.url } : {}), ...event.env } })
    } catch (error) {
      logError('story for agent launch', error)
      return next()
    } finally {
      clearTimeout(timer)
    }
  })

  handle('shortcut.workspaceStory', async ({ branch, displayName }) => ({
    story: await currentWorkspaceStory(branch, displayName ?? null)
  }))

  function linksChanged(branch: string): void {
    orca.panels.post('shortcut.linksChanged', { branch })
    void updateStatusBar()
  }

  async function changeLinks(
    branch: string,
    displayName: string | undefined,
    change: (key: string) => Promise<unknown>,
    emptyKeyMessage?: string
  ): Promise<{ story: WorkspaceStory | null }> {
    const key = shortBranch(branch)
    if (!key && emptyKeyMessage) throw new ShortcutError('no_workspace', emptyKeyMessage)
    await change(key)
    linksChanged(key)
    return { story: await currentWorkspaceStory(key, displayName ?? null) }
  }

  handle('shortcut.link', ({ branch, displayName, storyId }) =>
    changeLinks(
      branch,
      displayName,
      async (key) => {
        await mutateLinks((current) => ({ ...current, [key]: { storyId } }))
        await mutateIgnored((current) => {
          const ids = idsFor(current, key)
          if (!ids.includes(storyId)) return current
          const rest = { ...current, [key]: ids.filter((id) => id !== storyId) }
          if (rest[key].length === 0) delete rest[key]
          return rest
        })
      },
      'No workspace branch to link'
    )
  )

  handle('shortcut.unlink', ({ branch, displayName }) =>
    changeLinks(branch, displayName, (key) =>
      mutateLinks((current) => {
        const rest = { ...current }
        delete rest[key]
        return rest
      })
    )
  )

  handle('shortcut.ignoreMatch', ({ branch, displayName, storyId }) =>
    changeLinks(
      branch,
      displayName,
      (key) =>
        mutateIgnored((current) => {
          const ids = idsFor(current, key)
          return ids.includes(storyId) ? current : { ...current, [key]: [...ids, storyId] }
        }),
      'No workspace branch to unlink'
    )
  )

  function sameRepo(a: string | null, b: string | null): boolean {
    return a !== null && a === b
  }

  async function codeMatches(storyId: number, code: StoryCodeRefs | undefined): Promise<Map<string, number | null>> {
    const byPath = new Map<string, number | null>()
    let known: WorktreePullRequests[]
    try {
      known = await worktrees.get()
    } catch (error) {
      logUnlessUnsupported('storyWorkspaces', error)
      return byPath
    }
    const prs = (code?.pullRequests ?? []).map((pr) => ({ ...pr, url: normalizePullRequestUrl(pr.url), repo: repoFromUrl(pr.url) }))
    const branches = (code?.branches ?? []).map((b) => ({ name: shortBranch(b.name), repo: repoFromUrl(b.url) }))
    const longLived = (wt: WorktreePullRequests) => {
      const children = known.filter((other) => other.base === wt.branch && sameRepo(other.repo, wt.repo)).length
      return children >= 2 || (children === 1 && wt.base === null)
    }
    for (const wt of known) {
      const byUrl = prs.find((pr) => wt.pullRequests.some((own) => own.url === pr.url))
      if (byUrl) {
        byPath.set(wt.path, byUrl.number)
        continue
      }
      const byHead = prs.find((pr) => {
        const head = shortBranch(pr.branch)
        return head === wt.branch && head !== '' && head !== shortBranch(pr.target) && sameRepo(pr.repo, wt.repo) && !longLived(wt)
      })
      if (byHead) {
        byPath.set(wt.path, byHead.number)
        continue
      }
      if (branches.some((b) => b.name === wt.branch && sameRepo(b.repo, wt.repo))) {
        byPath.set(wt.path, null)
        continue
      }
      const current = wt.currentPullRequest
      if (current && storyIdsFromText(current.title).includes(storyId)) byPath.set(wt.path, current.number)
    }
    return byPath
  }

  handle('shortcut.storyWorkspaces', async ({ storyId, code }) => {
    const matching = codeMatches(storyId, code)
    let listed: { workspaces: { id: string; name: string; path: string; branch: string | null }[] }
    let all: Links
    let ignored: Ignored
    try {
      ;[listed, all, ignored] = await Promise.all([orca.host.call('workspace.list', {}), links(), ignoredMatches()])
    } catch (error) {
      return { workspaces: [], ...errorParts(error) }
    }
    if ((listed as { truncated?: boolean }).truncated) orca.log('storyWorkspaces: Orca returned a truncated workspace list')
    const byCode = await matching
    const workspaces: LinkedWorkspace[] = []
    for (const ws of listed.workspaces) {
      const branch = shortBranch(ws.branch)
      const linked = branch ? linkedStory(branch, all, ignored) : null
      if (linked && linked.source === 'link' && linked.storyId !== storyId) continue
      if (linked && linked.storyId === storyId) {
        workspaces.push({ id: ws.id, displayName: ws.name, branch, source: linked.source })
      } else if (byCode.has(ws.path) && !(branch && isIgnored(ignored, branch, storyId))) {
        const number = byCode.get(ws.path)
        workspaces.push({ id: ws.id, displayName: ws.name, branch, source: 'pr', ...(number ? { pullRequest: number } : {}) })
      }
    }
    return { workspaces }
  })

  handle('shortcut.openWorkspace', async ({ workspaceId }) => {
    await orca.host.call('workspace.open', { workspaceId })
    return { opened: true as const }
  })

  handle('shortcut.copy', async ({ text }) => {
    if (!text || text.length > 4096) throw new ShortcutError('invalid_params', 'Nothing to copy')
    await copyToClipboard(text)
    return { copied: true as const }
  })

  handle('shortcut.openInOrca', async ({ url }) => {
    await openBrowserTab(orcaRun, url)
    return { opened: true as const }
  })

  const projectList = ttlCache(PROJECT_CACHE_MS, () => listProjects(orcaRun))

  async function projectOfBranch(branch: string): Promise<string | null> {
    const wanted = shortBranch(branch)
    if (!wanted) return null
    const matches = (await worktrees.get()).filter((w) => w.branch === wanted && w.projectId)
    return matches.length === 1 ? matches[0].projectId : null
  }

  handle('shortcut.orcaProjects', async ({ branch }) => {
    const [projects, currentProjectId] = await Promise.all([
      projectList.get(),
      branch ? projectOfBranch(branch).catch(() => null) : Promise.resolve(null)
    ])
    return { projects, currentProjectId }
  })

  async function moveToStarted(storyId: number, stateId: number): Promise<string | null> {
    const fresh = await stories.get(storyId, 0)
    const target = fresh.workflowStates.find((s) => s.id === stateId)
    if (!target || target.type !== 'started' || (fresh.stateType !== 'unstarted' && fresh.stateType !== 'backlog')) return null
    const updated = await (await client()).updateStory(storyId, { workflow_state_id: stateId })
    if (updated) replaceStory(updated)
    else invalidateStory(storyId)
    return target.name
  }

  async function runStart(story: StoryDetail, name: string, options: Omit<CreateWorktreeOptions, 'name' | 'prompt' | 'comment'>, moveTo: number | null) {
    try {
      const created = await createWorktree(orcaRun, {
        ...options,
        name,
        prompt: buildLaunchPrompt(story, await stringSetting(orca, 'launchInstructions')),
        comment: `Shortcut sc-${story.id}: ${story.url}`
      })
      let warning = created.warning
      if (created.branch && storyIdFromBranch(created.branch) !== story.id) {
        const branch = created.branch
        try {
          await mutateLinks((current) => ({ ...current, [branch]: { storyId: story.id } }))
          linksChanged(branch)
        } catch (error) {
          logError(`link ${branch} to sc-${story.id}`, error)
          warning = [warning, `The workspace was created, but linking it to sc-${story.id} failed; link it from the story.`].filter(Boolean).join(' ')
        }
      }
      let movedTo: string | null = null
      if (moveTo !== null) {
        try {
          movedTo = await moveToStarted(story.id, moveTo)
        } catch (error) {
          logError(`move sc-${story.id} to started`, error)
          warning = [warning, `The workspace was created, but moving sc-${story.id} failed: ${errorParts(error).errorDetail}`].filter(Boolean).join(' ')
        }
      }
      orca.log(`startWorkspace sc-${story.id} -> ${created.branch ?? '?'}`)
      orca.panels.post('shortcut.workspaceStarted', {
        storyId: story.id,
        name,
        displayName: created.displayName,
        branch: created.branch,
        warning,
        movedTo
      })
    } catch (error) {
      const parts = errorParts(error)
      orca.log(`startWorkspace sc-${story.id} failed: ${parts.errorCode} ${parts.errorDetail}`)
      orca.panels.post('shortcut.workspaceFailed', { storyId: story.id, name, ...parts })
    } finally {
      starting.delete(story.id)
    }
  }

  handle('shortcut.startWorkspace', async ({ storyId, orcaProjectId, agent, activate, moveTo }) => {
    if (starting.has(storyId)) throw new ShortcutError('start_in_progress', `sc-${storyId} is already being started`)
    starting.add(storyId)
    let story: StoryDetail
    try {
      story = await stories.get(storyId)
    } catch (error) {
      starting.delete(storyId)
      throw error
    }
    const name = workspaceNameFor(story)
    void runStart(story, name, { projectId: orcaProjectId, agent, activate }, moveTo ?? null)
    return { accepted: true as const, name }
  })

  orca.commands.register('shortcut.currentStory', async () => {
    if (!(await hasToken())) return CONNECT_FIRST
    const linked = await currentWorkspaceStory(currentBranch, currentDisplayName)
    if (!linked) return 'No Shortcut story is linked to this workspace.'
    try {
      await openOwnPanel(orcaRun)
      await orca.storage.set(OPEN_REQUEST_KEY, linked.storyId)
      return undefined
    } catch (error) {
      logError('open panel', error)
    }
    const story = await stories.get(linked.storyId)
    const also = linked.otherStoryIds?.length ? `\nAlso: ${storyRefs(linked.otherStoryIds)}` : ''
    return `${storyLine(story)}\n${story.url}${also}`
  })
}
