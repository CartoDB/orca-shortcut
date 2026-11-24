import { byName, ttlCache, ttlMap } from './cache'
export const API_BASE = 'https://api.app.shortcut.com/api/v3'

export type StateType = 'backlog' | 'unstarted' | 'started' | 'done'

export interface WorkflowState {
  id: number
  name: string
  type: StateType
}

export interface StoryEpic {
  id: number
  name: string
  url: string | null
}

export interface StorySummary {
  id: number
  name: string
  epic: StoryEpic | null
  url: string
  type: string
  stateId: number
  stateName: string
  stateType: StateType | null
  owners: string[]
  updatedAt: string
}

export interface StoryComment {
  id: number
  author: string
  authorId: string | null
  createdAt: string
  text: string
}

export interface StoryTask {
  id: number
  description: string
  complete: boolean
}

export type PullRequestStatus = 'open' | 'draft' | 'merged' | 'closed'

export interface StoryPullRequest {
  id: number
  number: number
  title: string
  url: string
  status: PullRequestStatus
  target: string
  branch: string
}

export interface StoryBranch {
  name: string
  url: string
}

export interface StoryDetail extends StorySummary {
  description: string
  labels: string[]
  ownerIds: string[]
  workflowStates: WorkflowState[]
  comments: StoryComment[]
  estimate: number | null
  deadline: string | null
  blocked: boolean
  requester: string | null
  requesterId: string | null
  tasks: StoryTask[]
  pullRequests: StoryPullRequest[]
  branches: StoryBranch[]
}

export interface WorkspaceMember {
  id: string
  name: string
  mentionName: string
}

export class ShortcutError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
    readonly body?: string
  ) {
    super(message)
    this.name = 'ShortcutError'
  }
}

type Fetch = typeof fetch

interface RawState {
  id: number
  name: string
  type: StateType
  position?: number
}

interface RawWorkflow {
  id: number
  name: string
  states: RawState[]
}

interface RawMember {
  id: string
  disabled?: boolean
  profile?: { name?: string | null; mention_name?: string; deactivated?: boolean }
}

interface RawStory {
  id: number
  name: string
  epic_id?: number | null
  app_url: string
  story_type: string
  workflow_id: number
  workflow_state_id: number
  owner_ids?: string[]
  updated_at: string
  description?: string
  labels?: { name: string }[]
  comments?: { id: number; author_id: string | null; text: string | null; created_at: string; deleted?: boolean }[]
  estimate?: number | null
  deadline?: string | null
  blocked?: boolean
  requested_by_id?: string | null
  tasks?: { id: number; description: string; complete: boolean; position?: number }[]
  pull_requests?: {
    id: number
    number: number
    title?: string | null
    url: string
    merged?: boolean
    closed?: boolean
    draft?: boolean
    target_branch_name?: string
    branch_name?: string
  }[]
  branches?: { name: string; url: string; deleted?: boolean; pull_requests?: unknown[] }[]
}

function memberName(m: RawMember): string {
  return m.profile?.name || m.profile?.mention_name || m.id
}

function pullRequestStatus(pr: { merged?: boolean; closed?: boolean; draft?: boolean }): PullRequestStatus {
  if (pr.merged) return 'merged'
  if (pr.closed) return 'closed'
  return pr.draft ? 'draft' : 'open'
}

function needsReplace(current: string, from: string, to: string, conflictCode: string, conflictMessage: string): boolean {
  if (current === to) return false
  if (current !== from) throw new ShortcutError(conflictCode, conflictMessage)
  return true
}

function retryAfterMs(header: string | null): number {
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, RATE_LIMIT_WAIT_MAX_MS) : 1_000
}

function transportError(method: string, path: string, error: unknown): ShortcutError {
  if ((error as { name?: string })?.name === 'TimeoutError') {
    return new ShortcutError('shortcut_timeout', `${method} ${path}: no answer in ${REQUEST_TIMEOUT_MS / 1000} s`)
  }
  const cause = (error as { cause?: { code?: unknown } })?.cause?.code
  const detail = error instanceof TypeError ? (typeof cause === 'string' ? cause : 'request failed') : error instanceof Error ? error.message : String(error)
  return new ShortcutError('network', `${method} ${path}: ${detail}`)
}

function rejectedQuery(error: unknown): ShortcutError | null {
  if (!(error instanceof ShortcutError) || (error.status !== 400 && error.status !== 422)) return null
  let message = error.body?.trim() ?? ''
  try {
    const parsed = JSON.parse(message) as { message?: unknown }
    if (typeof parsed.message === 'string') message = parsed.message
  } catch {
    message = message.slice(0, 200)
  }
  message = message.slice(0, 300)
  return new ShortcutError('invalid_query', message || 'Shortcut rejected the search.')
}

const HTTP_ERROR_CODES: Record<number, string> = { 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 429: 'rate_limited' }
const CACHE_MS = 5 * 60_000
const OPEN_EPIC_PAGES = 4
const REQUEST_TIMEOUT_MS = 20_000
const RATE_LIMIT_WAIT_MAX_MS = 10_000
const EPIC_LOOKUPS_BEFORE_LIST = 3
const EPIC_LOOKUP_CONCURRENCY = 4

const byPosition = (a: { position?: number }, b: { position?: number }) => (a.position ?? 0) - (b.position ?? 0)

export class ShortcutClient {
  private readonly workflows = ttlCache(CACHE_MS, () => this.request<RawWorkflow[]>('GET', '/workflows'))
  private readonly members = ttlCache(CACHE_MS, async () => {
    const raw = await this.request<RawMember[]>('GET', '/members')
    return { raw, names: new Map(raw.map((m) => [m.id, memberName(m)] as [string, string])) }
  })
  private readonly openEpics = ttlCache(CACHE_MS, () => this.fetchOpenEpics())
  private readonly epicNames = ttlMap(CACHE_MS, (id: number) =>
    this.request<{ id: number; name: string; app_url?: string }>('GET', `/epics/${id}`).then((epic) => ({
      name: epic.name,
      url: epic.app_url ?? null
    }))
  )

  constructor(
    private readonly token: string,
    private readonly fetchImpl: Fetch = globalThis.fetch
  ) {}

  private async request<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
    let response: Response
    try {
      response = await this.fetchImpl(`${API_BASE}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'Shortcut-Token': this.token
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch (error) {
      throw transportError(method, path, error)
    }
    if (response.status === 429 && method === 'GET' && !retried) {
      await response.body?.cancel().catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, retryAfterMs(response.headers.get('Retry-After'))))
      return this.request<T>(method, path, body, true)
    }
    if (!response.ok) {
      const body = (await response.text().catch(() => '')).slice(0, 4000)
      const detail = `${method} ${path}: HTTP ${response.status} ${body.slice(0, 300)}`
      throw new ShortcutError(HTTP_ERROR_CODES[response.status] ?? 'http_error', detail, response.status, body)
    }
    if (response.status === 204) return undefined as T
    try {
      return (await response.json()) as T
    } catch (error) {
      throw transportError(method, path, error)
    }
  }

  async currentMember(): Promise<WorkspaceMember> {
    const m = await this.request<{ id: string; mention_name: string; name: string }>('GET', '/member')
    return { id: m.id, mentionName: m.mention_name, name: m.name }
  }

  private async loadMembers(): Promise<Map<string, string>> {
    return (await this.members.get()).names
  }

  async listMembers(): Promise<WorkspaceMember[]> {
    return (await this.members.get()).raw
      .filter((m) => !m.disabled && !m.profile?.deactivated)
      .map((m) => ({ id: m.id, name: memberName(m), mentionName: m.profile?.mention_name ?? '' }))
      .sort((a, b) => byName(a.name, b.name))
  }

  private async epics(stories: RawStory[]): Promise<Map<number, StoryEpic>> {
    const ids = [...new Set(stories.map((s) => s.epic_id).filter((id): id is number => typeof id === 'number'))]
    const openById = () => new Map((this.openEpics.peek() ?? []).map((e) => [e.id, e] as [number, StoryEpic]))
    let open = openById()
    if (ids.filter((id) => !open.has(id)).length > EPIC_LOOKUPS_BEFORE_LIST) {
      await this.openEpics.get().catch(() => undefined)
      open = openById()
    }
    const found: Array<{ name: string; url: string | null } | null> = []
    let next = 0
    const lookup = async (): Promise<void> => {
      while (next < ids.length) {
        const i = next++
        found[i] = open.get(ids[i]) ?? (await this.epicNames.get(ids[i]).catch(() => null))
      }
    }
    await Promise.all(Array.from({ length: EPIC_LOOKUP_CONCURRENCY }, lookup))
    return new Map(ids.map((id, i) => [id, { id, name: found[i]?.name ?? `Epic ${id}`, url: found[i]?.url ?? null }] as [number, StoryEpic]))
  }

  private async states(): Promise<Map<number, WorkflowState>> {
    const map = new Map<number, WorkflowState>()
    for (const wf of await this.workflows.get()) {
      for (const s of wf.states) map.set(s.id, { id: s.id, name: s.name, type: s.type })
    }
    return map
  }

  private summarize(story: RawStory, states: Map<number, WorkflowState>, members: Map<string, string>, epics: Map<number, StoryEpic>): StorySummary {
    const state = states.get(story.workflow_state_id)
    const epicId = typeof story.epic_id === 'number' ? story.epic_id : null
    return {
      id: story.id,
      name: story.name,
      epic: epicId === null ? null : (epics.get(epicId) ?? { id: epicId, name: `Epic ${epicId}`, url: null }),
      url: story.app_url,
      type: story.story_type,
      stateId: story.workflow_state_id,
      stateName: state?.name ?? String(story.workflow_state_id),
      stateType: state?.type ?? null,
      owners: (story.owner_ids ?? []).map((id) => members.get(id) ?? id),
      updatedAt: story.updated_at
    }
  }

  async warm(): Promise<void> {
    await Promise.allSettled([this.workflows.get(), this.members.get(), this.openEpics.get()])
  }

  listOpenEpics(): Promise<StoryEpic[]> {
    return this.openEpics.get()
  }

  private async fetchOpenEpics(): Promise<StoryEpic[]> {
    type Page = { data: { id: number; name: string; app_url?: string; started?: boolean }[]; next?: string | null }
    const params = new URLSearchParams({ query: '!is:done !is:archived', page_size: '250', detail: 'slim' })
    const epics: (StoryEpic & { started: boolean })[] = []
    let path: string | null = `/search/epics?${params}`
    for (let page = 0; path && page < OPEN_EPIC_PAGES; page += 1) {
      const result: Page = await this.request<Page>('GET', path)
      for (const e of result.data) epics.push({ id: e.id, name: e.name, url: e.app_url ?? null, started: e.started === true })
      path = result.next ? result.next.replace(/^\/api\/v3/, '') : null
    }
    return epics.sort((a, b) => Number(b.started) - Number(a.started) || byName(a.name, b.name)).map(({ started, ...epic }) => epic)
  }

  async searchStories(query: string, limit = 25, next?: string): Promise<{ stories: StorySummary[]; total: number; next: string | null }> {
    const params = new URLSearchParams({ query, page_size: String(Math.min(Math.max(limit, 1), 250)), detail: 'slim' })
    if (next) params.set('next', next)
    const [result, states, members] = await Promise.all([
      this.request<{ data: RawStory[]; total: number; next?: string | null }>('GET', `/search/stories?${params}`).catch((error: unknown) => {
        throw rejectedQuery(error) ?? error
      }),
      this.states(),
      this.loadMembers()
    ])
    const epics = await this.epics(result.data)
    return {
      stories: result.data.map((s) => this.summarize(s, states, members, epics)),
      total: result.total,
      next: result.next ? new URL(result.next, API_BASE).searchParams.get('next') : null
    }
  }

  async getStory(id: number): Promise<StoryDetail> {
    return this.toDetail(await this.request<RawStory>('GET', `/stories/${id}`))
  }

  private async toDetail(story: RawStory): Promise<StoryDetail> {
    const [workflows, states, members] = await Promise.all([this.workflows.get(), this.states(), this.loadMembers()])
    const workflow = workflows.find((w) => w.id === story.workflow_id)
    const epics = await this.epics([story])
    return {
      ...this.summarize(story, states, members, epics),
      description: story.description ?? '',
      labels: (story.labels ?? []).map((l) => l.name),
      ownerIds: story.owner_ids ?? [],
      workflowStates: [...(workflow?.states ?? [])].sort(byPosition).map((s) => ({ id: s.id, name: s.name, type: s.type })),
      comments: (story.comments ?? [])
        .filter((c) => !c.deleted && c.text)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
        .map((c) => ({
          id: c.id,
          author: (c.author_id && members.get(c.author_id)) || 'unknown',
          authorId: c.author_id ?? null,
          createdAt: c.created_at,
          text: c.text ?? ''
        })),
      estimate: typeof story.estimate === 'number' ? story.estimate : null,
      deadline: story.deadline ?? null,
      blocked: story.blocked === true,
      requester: (story.requested_by_id && members.get(story.requested_by_id)) || null,
      requesterId: story.requested_by_id ?? null,
      tasks: [...(story.tasks ?? [])].sort(byPosition).map((t) => ({ id: t.id, description: t.description, complete: t.complete })),
      pullRequests: (story.pull_requests ?? []).map((pr) => ({
        id: pr.id,
        number: pr.number,
        title: pr.title ?? '',
        url: pr.url,
        status: pullRequestStatus(pr),
        target: pr.target_branch_name ?? '',
        branch: pr.branch_name ?? ''
      })),
      branches: (story.branches ?? []).filter((b) => !b.deleted && (b.pull_requests ?? []).length === 0).map((b) => ({ name: b.name, url: b.url }))
    }
  }

  async setTaskComplete(storyId: number, taskId: number, complete: boolean): Promise<void> {
    await this.request('PUT', `/stories/${storyId}/tasks/${taskId}`, { complete })
  }

  async updateStory(
    id: number,
    fields: {
      workflow_state_id?: number
      owner_ids?: string[]
      description?: string
      requested_by_id?: string
      epic_id?: number | null
    }
  ): Promise<StoryDetail | null> {
    const story = await this.request<RawStory>('PUT', `/stories/${id}`, fields)
    const complete = ['comments', 'tasks', 'pull_requests', 'branches', 'owner_ids'].every((key) =>
      Array.isArray((story as unknown as Record<string, unknown> | undefined)?.[key])
    )
    return complete ? this.toDetail(story).catch(() => null) : null
  }

  async replaceDescription(id: number, from: string, to: string): Promise<void> {
    const current = (await this.request<RawStory>('GET', `/stories/${id}`)).description ?? ''
    if (needsReplace(current, from, to, 'edit_conflict', 'The description changed in Shortcut since you started editing it.')) {
      await this.updateStory(id, { description: to })
    }
  }

  async changeOwners(id: number, add: string[], remove: string[]): Promise<void> {
    if (add.length === 0 && remove.length === 0) return
    await this.request('PUT', '/stories/bulk', {
      story_ids: [id],
      ...(add.length ? { owner_ids_add: add } : {}),
      ...(remove.length ? { owner_ids_remove: remove } : {})
    })
  }

  async editComment(storyId: number, commentId: number, from: string, to: string): Promise<void> {
    const current = (await this.request<{ text?: string | null }>('GET', `/stories/${storyId}/comments/${commentId}`)).text ?? ''
    if (needsReplace(current, from, to, 'comment_conflict', 'The comment changed in Shortcut since you started editing it.')) {
      await this.request('PUT', `/stories/${storyId}/comments/${commentId}`, { text: to })
    }
  }

  async deleteComment(storyId: number, commentId: number): Promise<void> {
    await this.request('DELETE', `/stories/${storyId}/comments/${commentId}`)
  }

  async addComment(id: number, text: string): Promise<void> {
    await this.request('POST', `/stories/${id}/comments`, { text })
  }
}
