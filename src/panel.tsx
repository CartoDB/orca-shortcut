import {
  atom,
  RelativeTime,
  storage,
  Box,
  settings,
  Tabs,
  Tab,
  Progress,
  Checkbox,
  Badge,
  Button,
  Callout,
  Link,
  Card,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  Markdown,
  on,
  plugin,
  read,
  Row,
  Select,
  Separator,
  Skeleton,
  shell,
  Spinner,
  Stack,
  Switch,
  set,
  Text,
  update,
  Textarea,
  type Atom,
  type JsonValue,
  type OrcaNode,
  type PanelContext,
  type PluginRequestInput
} from 'orca'
import { byName } from './cache'
import { shortBranch, storyRefs, workspaceNameFor } from './context'
import {
  defaultViews,
  fillMentionName,
  OPEN_REQUEST_KEY,
  OPEN_STORY_KEY,
  readErrorCode,
  splitViews,
  VIEWS_KEY,
  type SavedView,
  type ConnectionStatus,
  type LinkedWorkspace,
  type OrcaProject,
  type StoryDetail,
  type StoryEdit,
  type StoryEpic,
  type StorySummary,
  type WorkspaceMember,
  type WorkspaceStory
} from './protocol'

const AGENTS = [
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'gemini', label: 'Gemini' },
  { value: 'none', label: 'No agent' }
]

const ERROR_TEXT: Record<string, string> = {
  not_configured: 'Connect Shortcut first.',
  unauthorized: 'Shortcut rejected the API token. Check it in Shortcut → Settings → API Tokens.',
  forbidden: "Your Shortcut role doesn't allow this action.",
  start_in_progress: 'This story is already being started.',
  orca_cli_missing: 'The orca command was not found. Set ORCA_CLI to its path, then restart Orca.',
  not_found: 'Shortcut could not find that story.',
  rate_limited: 'Shortcut rate limit reached. Try again in a minute.',
  network: 'Could not reach Shortcut.',
  invalid_token: 'Paste an API token.',
  empty_comment: 'Write a comment first.',
  no_workspace: 'Open a workspace first.',
  orca_cli: 'The orca CLI failed.',
  timeout: 'Orca took too long to answer. If you were starting a workspace, check whether it was created before trying again.',
  shortcut_timeout: 'Shortcut took too long to answer. Try again.',
  comment_conflict: 'The comment changed in Shortcut since you started editing it. Copy your text, reload the story, and edit again.',
  edit_conflict: 'The description changed in Shortcut since you started editing it. Copy your text, reload the story, and edit again.',
  clipboard_unavailable: "Couldn't copy: this system has no clipboard command the plugin can use (pbcopy, wl-copy, xclip, xsel or clip).",
  secrets_unavailable: "Orca can't store secrets on this machine (no OS key store), so the token was not saved."
}

const connection = atom<ConnectionStatus | null>(null)
const tokenDraft = atom('')
const busy = atom(false)
const error = atom<string | null>(null)
const notice = atom<string | null>(null)
type MessageArea = 'top' | 'workspace' | 'tasks' | 'content' | 'details'
const messagePlace = atom<{ area: MessageArea; story: number | null }>({ area: 'top', story: null })

const NOTICE_MS = 4_000
let noticeTimer: ReturnType<typeof setTimeout> | null = null

function say(text: string | null): void {
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = null
  set(notice, text)
  if (!text) return
  noticeTimer = setTimeout(() => {
    noticeTimer = null
    if (read(notice) === text) set(notice, null)
  }, NOTICE_MS)
}

function at(area: MessageArea, story: number | null = read(detail)?.id ?? null): void {
  set(messagePlace, { area, story })
}

function clearMessagesOf(other: number | null): void {
  const owner = read(messagePlace).story
  if (owner === null || owner === other) return
  set(error, null)
  say(null)
}

const workspace = atom<{ branch: string; displayName: string } | null>(null)
const workspaceStory = atom<WorkspaceStory | null>(null)

const collapsedEpics = atom<string[]>('shortcut.collapsedEpics', [], { persist: 'plugin' })
const searchDraft = atom('')
const searchQuery = atom('')
const storedViews = atom<unknown>(VIEWS_KEY, null, { persist: 'storage' })
const views = atom<SavedView[] | null>(null)
const activeViewId = atom<string | null>('shortcut.activeView', null, { persist: 'plugin' })
const renaming = atom<{ id: string; name: string } | null>(null)
const newViewName = atom<string | null>(null)
let unreadableViews: unknown[] = []
let viewSync = { writes: Promise.resolve() as Promise<unknown>, pending: 0 }

function setViews(list: SavedView[]): void {
  const active = activeView().id
  set(views, list)
  if (list.some((v) => v.id === active)) set(activeViewId, active)
  const stored = [...list, ...unreadableViews] as JsonValue[]
  const sync = viewSync
  sync.pending += 1
  sync.writes = sync.writes
    .then(() => storage.set(VIEWS_KEY, stored))
    .catch(() => undefined)
    .finally(() => {
      sync.pending -= 1
    })
}

function adoptViews(value: unknown): void {
  const before = activeView()
  const edited = searchEdited()
  const { views: list, unreadable } = splitViews(value)
  unreadableViews = unreadable
  set(views, list.length > 0 ? list : null)
  if (read(activeViewId) !== activeView().id) set(activeViewId, activeView().id)
  if (read(renaming) && !list.some((v) => v.id === read(renaming)?.id)) set(renaming, null)
  fillStoredMentionName()
  if (!edited && activeView().query !== before.query) resetSearch()
}

function fillStoredMentionName(): void {
  const mention = read(connection)?.user?.mentionName
  const list = read(views)
  if (!mention || !list?.some((v) => v.query.includes('{me}'))) return
  setViews(list.map((v) => ({ ...v, query: fillMentionName(v.query, mention) })))
}
const managingViews = atom(false)
const confirmingDelete = atom<string | null>(null)
const queryError = atom<{ query: string; message: string } | null>(null)
const listQuery = atom<string | null>(null)
const nextPage = atom<{ query: string; next: string } | null>(null)
const loadingMore = atom(false)
const stories = atom<StorySummary[] | null>(null)
const total = atom(0)
const loadingList = atom(false)

const detail = atom<StoryDetail | null>(null)
const previewing = atom<number | null>(null)
const openStoryId = atom<number | null>(OPEN_STORY_KEY, null, { persist: 'storage' })
const commentDraft = atom('')
const statePickerOpen = atom(false)
const commentEdit = atom<{ storyId: number; commentId: number; base: string; text: string } | null>(null)
const commentDeleting = atom<number | null>(null)
const descriptionDraft = atom<{ storyId: number; base: string; text: string } | null>(null)
const members = atom<WorkspaceMember[] | null>(null)
const openEpics = atom<StoryEpic[] | null>(null)
const pickerErrors = atom<{ members?: string; epics?: string }>({})

const projects = atom<OrcaProject[]>([])
const projectsError = atom<string | null>(null)
const startingStories = atom<number[]>([])
const storyWorkspaces = atom<{ storyId: number; workspaces: LinkedWorkspace[]; error?: string } | null>(null)
const launchProject = atom('')
const launchAgent = atom('shortcut.agent', 'claude', { persist: 'plugin' })
const launchActivate = atom('shortcut.activate', true, { persist: 'plugin' })

const LOAD_MS = 60_000
const WRITE_MS = 90_000
const REQUEST_TIMEOUTS: Record<string, number> = {
  'shortcut.connect': LOAD_MS,
  'shortcut.story': LOAD_MS,
  'shortcut.stories': LOAD_MS,
  'shortcut.members': LOAD_MS,
  'shortcut.epics': LOAD_MS,
  'shortcut.setState': WRITE_MS,
  'shortcut.assignToMe': WRITE_MS,
  'shortcut.comment': WRITE_MS,
  'shortcut.editComment': WRITE_MS,
  'shortcut.deleteComment': WRITE_MS,
  'shortcut.setTask': WRITE_MS,
  'shortcut.editStory': WRITE_MS,
  'shortcut.link': WRITE_MS,
  'shortcut.unlink': WRITE_MS,
  'shortcut.ignoreMatch': WRITE_MS,
  'shortcut.startWorkspace': WRITE_MS
}

const request = ((name: string, input?: unknown) =>
  REQUEST_TIMEOUTS[name]
    ? plugin.request(name as never, input as never, { timeoutMs: REQUEST_TIMEOUTS[name] } as never)
    : plugin.request(name as never, input as never)) as typeof plugin.request

function latest(): { take(): () => boolean; watch(): () => boolean; cancel(): void } {
  let n = 0
  return {
    take() {
      const mine = ++n
      return () => mine === n
    },
    watch() {
      const mine = n
      return () => mine === n
    },
    cancel() {
      n += 1
    }
  }
}

function ownedError(): { show(text: string): void; clear(): void } {
  let mine: string | null = null
  return {
    show(text) {
      mine = text
      fail(text, 'top', null)
    },
    clear() {
      if (mine !== null && read(error) === mine) set(error, null)
      mine = null
    }
  }
}

function showError(e: unknown): void {
  set(error, errorText(e))
}

function fail(text: string, area: MessageArea, story: number | null = read(detail)?.id ?? null): void {
  at(area, story)
  set(error, text)
}

function errorText(e: unknown): string {
  const { code, message } = readErrorCode(e)
  if (code && ERROR_TEXT[code]) {
    return ['orca_cli', 'network', 'timeout'].includes(code) ? `${ERROR_TEXT[code]} ${message}` : ERROR_TEXT[code]
  }
  return message
}

let pending = 0

async function run(fn: () => Promise<void>, options: { keepMessages?: boolean } = {}): Promise<void> {
  pending += 1
  set(busy, true)
  const place = read(messagePlace)
  if (!options.keepMessages) {
    set(error, null)
    say(null)
  }
  try {
    await fn()
  } catch (e) {
    set(messagePlace, place)
    showError(e)
  } finally {
    pending -= 1
    set(busy, pending > 0)
  }
}

const listCalls = latest()
const listError = ownedError()
const storyCalls = latest()
const reloadCalls = latest()

function showStory(story: StoryDetail): void {
  if (read(detail)?.id !== story.id) return
  set(detail, story)
  const edit = read(commentEdit)
  if (edit?.storyId === story.id && !story.comments.some((c) => c.id === edit.commentId)) {
    set(commentEdit, null)
    fail('The comment you were editing was deleted in Shortcut.', 'content')
  }
  if (read(commentDeleting) !== null && !story.comments.some((c) => c.id === read(commentDeleting))) set(commentDeleting, null)
}

function reloadStory(id: number, fresh = true): Promise<StoryDetail | null> {
  if (read(detail)?.id !== id) return Promise.resolve(null)
  const current = reloadCalls.take()
  return request('shortcut.story', { id, fresh }).then((story) => {
    if (!current()) return null
    showStory(story)
    return story
  })
}

function afterWrite(id: number, answer: { story: StoryDetail | null }, done: string, announce = true): void {
  if (answer.story) {
    reloadCalls.cancel()
    showStory(answer.story)
    if (announce) say(done)
    return
  }
  say(`${done} Reloading the story…`)
  void reloadStory(id).then(
    () => say(done),
    () => say(`${done} Couldn't reload the story; use refresh to see the change.`)
  )
}

function savedViews(): readonly SavedView[] {
  const list = read(views)
  return list && list.length > 0 ? list : defaultViews(read(connection)?.user?.mentionName)
}

function nameTaken(name: string, except: string | null): boolean {
  const wanted = name.trim().toLowerCase()
  return savedViews().some((v) => v.id !== except && v.name.trim().toLowerCase() === wanted)
}

function activeView(): SavedView {
  const list = savedViews()
  return list.find((v) => v.id === read(activeViewId)) ?? list[0]
}

function showView(id: string): void {
  set(activeViewId, id)
  resetSearch()
}

function resetSearch(): void {
  const query = activeView().query
  set(newViewName, null)
  set(searchDraft, query)
  set(searchQuery, query)
  void loadStories()
}

function searchEdited(): boolean {
  return read(searchQuery).trim() !== activeView().query
}

function accountKnown(): boolean {
  return Boolean(read(connection)?.user)
}

function searchSavable(): boolean {
  return accountKnown() && !read(queryError) && !read(loadingList) && read(searchDraft).trim() === read(searchQuery).trim()
}

function saveSearchToView(): void {
  const id = activeView().id
  const query = read(searchQuery).trim()
  if (!query || !searchSavable()) return
  setViews(savedViews().map((v) => (v.id === id ? { ...v, query } : v)))
}

function saveNewView(): void {
  const name = read(newViewName)?.trim()
  const query = read(searchQuery).trim()
  if (!name || !query || nameTaken(name, null) || !searchSavable()) return
  set(newViewName, null)
  const id = `v-${Date.now().toString(36)}`
  setViews([...savedViews(), { id, name, query }])
  set(activeViewId, id)
}

function renameView(): void {
  const form = read(renaming)
  const name = form?.name.trim()
  if (!form || !name || nameTaken(name, form.id) || !accountKnown()) return
  set(renaming, null)
  setViews(savedViews().map((v) => (v.id === form.id ? { ...v, name } : v)))
}

function deleteView(id: string): void {
  if (!accountKnown()) return
  const wasActive = activeView().id === id
  const list = savedViews().filter((v) => v.id !== id)
  set(confirmingDelete, null)
  if (read(renaming)?.id === id) set(renaming, null)
  setViews(list)
  if (wasActive) showView(savedViews()[0].id)
}

function moveView(id: string, by: -1 | 1): void {
  if (!accountKnown()) return
  const list = [...savedViews()]
  const from = list.findIndex((v) => v.id === id)
  const to = from + by
  if (from < 0 || to < 0 || to >= list.length) return
  ;[list[from], list[to]] = [list[to], list[from]]
  setViews(list)
}

function appliedQuery(): string {
  return read(searchQuery).trim() || activeView().query
}

function queryReady(query: string): boolean {
  return Boolean(query) && (accountKnown() || !query.includes('{me}'))
}

async function loadStories(): Promise<void> {
  if (!read(connection)?.configured) return
  const query = appliedQuery()
  const current = listCalls.take()
  const shown = query === read(listQuery) ? Math.min(read(stories)?.length ?? 0, MAX_SHOWN_STORIES) : 0
  set(nextPage, null)
  if (read(queryError)?.query !== query) set(queryError, null)
  if (!queryReady(query)) {
    set(stories, null)
    set(listQuery, null)
    set(loadingList, false)
    return
  }
  set(loadingList, true)
  try {
    const answer = await request('shortcut.stories', shown > 0 ? { query, size: shown } : { query })
    if (!current()) return
    set(stories, answer.stories)
    set(listQuery, query)
    set(total, answer.total)
    set(nextPage, answer.next ? { query, next: answer.next } : null)
    set(queryError, null)
    listError.clear()
  } catch (e) {
    if (!current()) return
    const { code, message } = readErrorCode(e)
    if (code === 'invalid_query') {
      set(queryError, { query, message })
      set(stories, null)
      set(listQuery, null)
      listError.clear()
    } else {
      listError.show(errorText(e))
    }
  } finally {
    if (current()) set(loadingList, false)
  }
}

async function loadMoreStories(): Promise<void> {
  const page = read(nextPage)
  if (!page || read(loadingMore) || read(loadingList)) return
  const current = listCalls.watch()
  set(loadingMore, true)
  try {
    const answer = await request('shortcut.stories', page)
    if (!current()) return
    update(stories, (list) => {
      const seen = new Set((list ?? []).map((s) => s.id))
      return [...(list ?? []), ...answer.stories.filter((s) => !seen.has(s.id))]
    })
    set(total, answer.total)
    set(nextPage, answer.next ? { query: page.query, next: answer.next } : null)
  } catch (e) {
    if (current()) listError.show(errorText(e))
  } finally {
    set(loadingMore, false)
  }
}

function copyViewSearch(view: SavedView): void {
  at('top', null)
  void request('shortcut.copy', { text: view.query }).then(
    () => say(`Copied the search of ${view.name}.`),
    showError
  )
}

const workspaceStoryCalls = latest()

function setWorkspaceStory(story: WorkspaceStory | null): void {
  workspaceStoryCalls.cancel()
  set(workspaceStory, story)
}

async function loadWorkspaceStory(): Promise<{ story: WorkspaceStory | null } | null> {
  const ws = read(workspace)
  const current = workspaceStoryCalls.take()
  if (!ws) {
    set(workspaceStory, null)
    return { story: null }
  }
  try {
    const answer = await request('shortcut.workspaceStory', { branch: ws.branch, displayName: ws.displayName })
    if (current()) set(workspaceStory, answer.story)
    return { story: answer.story }
  } catch {
    if (current()) set(workspaceStory, null)
    return null
  }
}

const followWorkspace = atom(true)

async function loadSetting<T>(target: Atom<T>, key: string, parse: (value: unknown) => T, fallback: T): Promise<void> {
  try {
    set(target, parse(await settings.get(key)))
  } catch {
    set(target, fallback)
  }
}

const loadFollowWorkspace = () => loadSetting(followWorkspace, 'followWorkspace', (value) => value !== false, true)

const followCalls = latest()
let workspaceSeen = false
let userOpening = 0

let postingComment: number | null = null

function hasUnsavedEdits(): boolean {
  const shown = read(detail)
  if (!shown) return false
  return postingComment === shown.id || Boolean(read(commentDraft).trim()) || read(descriptionDraft)?.storyId === shown.id || read(commentEdit)?.storyId === shown.id
}

async function followSwitch(): Promise<void> {
  const current = followCalls.take()
  const ws = read(workspace)
  const found = await loadWorkspaceStory()
  if (!current() || read(workspace) !== ws || !found) return
  if (!read(followWorkspace) || !read(connection)?.configured || userOpening > 0 || hasUnsavedEdits()) return
  const shown = read(detail)
  const next = found.story?.storyId ?? null
  if (next !== null && next !== shown?.id) {
    await openStory(next, { followed: true })
  } else if (next === null && shown && read(openStoryFollowed)) {
    closeStory()
  } else {
    storyCalls.cancel()
  }
}

const projectCalls = latest()

let projectPicked = false

async function loadProjects(followWorkspace = false): Promise<void> {
  const latestCall = projectCalls.take()
  try {
    const ws = read(workspace)
    const answer = await request('shortcut.orcaProjects', ws?.branch ? { branch: ws.branch, displayName: ws.displayName } : {})
    if (!latestCall()) return
    set(projects, answer.projects)
    set(projectsError, null)
    const current = read(launchProject)
    if ((followWorkspace && answer.currentProjectId && !projectPicked) || !answer.projects.some((p) => p.id === current)) {
      set(launchProject, answer.currentProjectId ?? answer.projects[0]?.id ?? '')
    }
  } catch (e) {
    if (latestCall()) set(projectsError, errorText(e))
  }
}

let statusError = ownedError()
let statusRetry: ReturnType<typeof setTimeout> | undefined
const STATUS_RETRY_MS = 30_000
const statusCalls = latest()

function stopStatusRetry(): void {
  statusCalls.cancel()
  clearTimeout(statusRetry)
  statusRetry = undefined
}

function retryStatus(): void {
  const current = statusCalls.take()
  statusRetry = setTimeout(() => {
    statusRetry = undefined
    void request('shortcut.status').then(
      (status) => {
        if (!current()) return
        if (status.user || !status.configured) afterStatus(status)
        else retryStatus()
      },
      () => {
        if (current()) retryStatus()
      }
    )
  }, STATUS_RETRY_MS)
}

function afterStatus(status: ConnectionStatus): void {
  stopStatusRetry()
  const previous = read(connection)
  const switched = !previous?.configured || Boolean(previous.user && status.user && previous.user.id !== status.user.id)
  const keepSearch = !switched && searchEdited()
  const typing = !switched && read(searchDraft).trim() !== read(searchQuery).trim()
  set(connection, status)
  if (status.errorCode) statusError.show(errorText({ code: status.errorCode, message: status.errorDetail }))
  else statusError.clear()
  if (status.configured && !status.user) retryStatus()
  if (status.configured) {
    fillStoredMentionName()
    if (!keepSearch) {
      if (!typing) set(searchDraft, activeView().query)
      set(searchQuery, activeView().query)
    }
    void loadStories()
    void loadProjects()
    void loadWorkspaceStory()
    const remembered = read(openStoryId)
    void takeOpenRequest().then((requested) => {
      if (!requested && remembered !== null && !read(detail)) void restoreStory(remembered, { followed: read(openStoryFollowed) })
    })
  }
}

async function takeOpenRequest(): Promise<boolean> {
  const value = await storage.get(OPEN_REQUEST_KEY).catch(() => null)
  const status = read(connection)
  if (typeof value !== 'number' || !status) return false
  void storage.delete(OPEN_REQUEST_KEY).catch(() => undefined)
  if (read(detail)?.id === value || !status.configured) return true
  if (hasUnsavedEdits()) {
    refuseOpen(value)
    return true
  }
  void restoreStory(value, { external: true })
  return true
}

function connect(): Promise<void> {
  return run(async () => {
    const status = await request('shortcut.connect', { token: read(tokenDraft) })
    set(tokenDraft, '')
    resetPickers()
    afterStatus(status)
  })
}

function disconnect(): Promise<void> {
  stopStatusRetry()
  return run(async () => {
    listCalls.cancel()
    storyCalls.cancel()
    set(stories, null)
    set(detail, null)
    set(openStoryId, null)
    resetPickers()
    afterStatus(await request('shortcut.disconnect'))
  })
}

const openStoryFollowed = atom('shortcut.openStoryFollowed', false, { persist: 'plugin' })

function previewOf(row: StorySummary): StoryDetail {
  return {
    ...row,
    description: '',
    labels: [],
    ownerIds: [],
    workflowStates: [],
    comments: [],
    estimate: null,
    deadline: null,
    blocked: false,
    requester: null,
    requesterId: null,
    tasks: [],
    pullRequests: [],
    branches: []
  }
}

function presentStory(story: StoryDetail, followed: boolean): void {
  set(previewing, null)
  clearMessagesOf(story.id)
  set(openStoryFollowed, followed)
  set(commentDraft, '')
  set(storyWorkspaces, null)
  set(showAllTasks, false)
  resetEdits()
  set(detail, story)
  loadPickers()
  void loadStoryWorkspaces(story.id)
}

function openStory(id: number, options: { followed?: boolean } = {}): Promise<void> {
  if (!options.followed) at('top')
  const current = storyCalls.take()
  if (!options.followed) {
    followCalls.cancel()
    userOpening += 1
  }
  const row = !read(detail) ? read(stories)?.find((s) => s.id === id) : undefined
  const seed = row ? previewOf(row) : null
  const dropSeed = () => {
    if (seed && read(detail) === seed) {
      set(previewing, null)
      set(detail, null)
    }
  }
  if (seed) {
    resetEdits()
    set(commentDraft, '')
    set(storyWorkspaces, null)
    set(showAllTasks, false)
    set(statePickerOpen, false)
    set(previewing, id)
    set(detail, seed)
  }
  return run(async () => {
    let story: StoryDetail
    try {
      story = await request('shortcut.story', { id })
    } catch (e) {
      dropSeed()
      throw e
    } finally {
      if (!options.followed) userOpening -= 1
    }
    if (!current() || (options.followed && hasUnsavedEdits())) {
      dropSeed()
      return
    }
    presentStory(story, Boolean(options.followed))
    projectPicked = false
    set(openStoryId, story.id)
    if (read(projects).length === 0) void loadProjects()
  }, { keepMessages: Boolean(options.followed) })
}

function currentBranch(): string {
  return shortBranch(read(workspace)?.branch)
}

function reloadOpenWorkspaces(): Promise<void> {
  const open = read(detail)
  return open && read(previewing) !== open.id ? loadStoryWorkspaces(open.id) : Promise.resolve()
}

const workspacesCalls = latest()
const AGENT_REFRESH_MS = 1_000
let agentRefresh: ReturnType<typeof setTimeout> | undefined

const agentCalls = latest()

async function refreshAgentStatus(): Promise<void> {
  const shown = read(storyWorkspaces)
  if (!shown || shown.workspaces.length === 0) return
  const current = agentCalls.take()
  let agents: Record<string, LinkedWorkspace['agent'] | null>
  try {
    ;({ agents } = await request('shortcut.agentStatus', { ids: shown.workspaces.map((w) => w.id) }))
  } catch {
    return
  }
  const now = read(storyWorkspaces)
  if (!current() || now?.storyId !== shown.storyId) return
  set(storyWorkspaces, {
    ...now,
    workspaces: now.workspaces.map((w) => {
      if (!Object.hasOwn(agents, w.id)) return w
      const { agent: _previous, ...rest } = w
      const agent = agents[w.id]
      return agent ? { ...rest, agent } : rest
    })
  })
}
let linksVersion = 0
let workspacesLoad: { storyId: number; linksVersion: number; done: Promise<void> } | null = null

function loadStoryWorkspaces(storyId: number): Promise<void> {
  const story = read(detail)
  if (story?.id !== storyId || read(previewing) === storyId) return Promise.resolve()
  if (workspacesLoad?.storyId === storyId && workspacesLoad.linksVersion === linksVersion) return workspacesLoad.done
  const load = { storyId, linksVersion, done: fetchStoryWorkspaces(story) }
  workspacesLoad = load
  void load.done.finally(() => {
    if (workspacesLoad === load) workspacesLoad = null
  })
  return load.done
}

async function fetchStoryWorkspaces(story: StoryDetail): Promise<void> {
  const storyId = story.id
  const current = workspacesCalls.take()
  let found: { storyId: number; workspaces: LinkedWorkspace[]; error?: string }
  try {
    const code = {
      pullRequests: story.pullRequests.map((pr) => ({ url: pr.url, number: pr.number, branch: pr.branch ?? '', target: pr.target })),
      branches: story.branches.map((b) => ({ name: b.name, url: b.url }))
    }
    const answer = await request('shortcut.storyWorkspaces', { storyId, code })
    found = {
      storyId,
      workspaces: answer.workspaces,
      ...(answer.errorCode ? { error: errorText({ code: answer.errorCode, message: answer.errorDetail ?? '' }) } : {})
    }
  } catch (e) {
    found = { storyId, workspaces: [], error: errorText(e) }
  }
  const shown = read(storyWorkspaces)?.storyId === storyId ? read(storyWorkspaces)!.workspaces : []
  if (found.error && found.workspaces.length === 0 && shown.length > 0) {
    found = { ...found, workspaces: shown }
  } else {
    const badges = new Map(shown.map((w) => [w.id, w.agent]))
    found = { ...found, workspaces: found.workspaces.map((w) => (badges.get(w.id) ? { ...w, agent: badges.get(w.id) } : w)) }
  }
  if (!current() || read(detail)?.id !== storyId) return
  set(storyWorkspaces, found)
  void refreshAgentStatus()
}

function openWorkspace(target: LinkedWorkspace): Promise<void> {
  at('workspace')
  return run(async () => {
    await request('shortcut.openWorkspace', { workspaceId: target.id })
  })
}

function storyAction(area: MessageArea, action: (story: StoryDetail) => Promise<void>, skip?: (story: StoryDetail) => boolean): Promise<void> {
  at(area)
  const story = read(detail)
  if (!story || read(previewing) === story.id || skip?.(story)) return Promise.resolve()
  return run(() => action(story))
}

function refreshStory(): Promise<void> {
  return storyAction('top', async (story) => {
    await reloadStory(story.id)
    await loadStoryWorkspaces(story.id)
  })
}

function resetEdits(): void {
  set(commentEdit, null)
  set(commentDeleting, null)
  set(startAnother, false)
  set(statePickerOpen, false)
  set(descriptionDraft, null)
}

function closeStory(): void {
  storyCalls.cancel()
  set(previewing, null)
  clearMessagesOf(null)
  set(commentDraft, '')
  resetEdits()
  set(detail, null)
  set(openStoryId, null)
}

function refuseOpen(id: number): void {
  const shown = read(detail)
  if (!shown) return
  fail(`Save or cancel your edit on sc-${shown.id}, then open sc-${id} again.`, 'top')
  set(openStoryId, shown.id)
}

async function restoreStory(id: number, options: { followed?: boolean; external?: boolean } = {}): Promise<void> {
  const current = storyCalls.take()
  if (!options.followed) followCalls.cancel()
  userOpening += 1
  let story: StoryDetail
  try {
    story = await request('shortcut.story', { id, fresh: true })
  } catch (e) {
    if (!current()) return
    at('top')
    const missing = readErrorCode(e).code === 'not_found'
    if (missing) set(openStoryId, read(detail)?.id ?? null)
    if (!missing || options.external) set(error, errorText(e))
    return
  } finally {
    userOpening -= 1
  }
  if (!current()) return
  if (hasUnsavedEdits()) {
    refuseOpen(id)
    return
  }
  at('top')
  presentStory(story, Boolean(options.followed))
}

type StoryWrite = 'shortcut.setState' | 'shortcut.assignToMe' | 'shortcut.comment' | 'shortcut.editComment' | 'shortcut.deleteComment' | 'shortcut.setTask' | 'shortcut.editStory'

async function writeStory<K extends StoryWrite>(name: K, input: PluginRequestInput<K> & { id: number }, done: string, announce = true): Promise<void> {
  const answer = (await request(name as never, input as never)) as { story: StoryDetail | null }
  afterWrite(input.id, answer, done, announce)
}

async function optimistically(story: StoryDetail, shown: StoryDetail, write: () => Promise<void>): Promise<void> {
  set(detail, shown)
  try {
    await write()
  } catch (e) {
    if (read(detail) === shown) set(detail, story)
    throw e
  }
}

function setState(stateId: number): Promise<void> {
  return storyAction(
    'top',
    async (story) => {
      const target = story.workflowStates.find((s) => s.id === stateId)
      const state = target ? { stateId, stateName: target.name, stateType: target.type } : null
      const row = read(stories)?.find((s) => s.id === story.id)
      const patchRow = (patch: Partial<StorySummary>) => update(stories, (list) => list?.map((s) => (s.id === story.id ? { ...s, ...patch } : s)) ?? null)
      if (state) patchRow(state)
      try {
        await optimistically(story, state ? { ...story, ...state } : story, () => writeStory('shortcut.setState', { id: story.id, stateId }, 'State updated.'))
      } catch (e) {
        if (state && row) patchRow({ stateId: row.stateId, stateName: row.stateName, stateType: row.stateType })
        throw e
      }
      void loadStories()
    },
    (story) => story.stateId === stateId
  )
}

const PICKER_STALE_MS = 5 * 60_000
let pickersLoadedAt = 0

function resetPickers(): void {
  set(members, null)
  set(openEpics, null)
  set(pickerErrors, {})
  set(storyWorkspaces, null)
  set(workspaceStory, null)
  pickersLoadedAt = 0
  cancelPickerLoads()
}

const pickerCalls = latest()
const loadingPickers = new Set<'members' | 'epics'>()

function cancelPickerLoads(): void {
  pickerCalls.cancel()
  loadingPickers.clear()
}

function loadPicker<K extends 'members' | 'epics'>(kind: K, request: () => Promise<unknown>, store: (value: never) => void): void {
  if (loadingPickers.has(kind)) return
  loadingPickers.add(kind)
  const current = pickerCalls.watch()
  if (read(pickerErrors)[kind]) update(pickerErrors, (all) => ({ ...all, [kind]: undefined }))
  void request()
    .then(
      (value) => {
        if (current()) store(value as never)
      },
      (e) => {
        if (current()) update(pickerErrors, (all) => ({ ...all, [kind]: errorText(e) }))
      }
    )
    .finally(() => {
      if (current()) loadingPickers.delete(kind)
    })
}

function loadPickers(): void {
  if (pickersLoadedAt && Date.now() - pickersLoadedAt > PICKER_STALE_MS) {
    pickersLoadedAt = 0
    if (!loadingPickers.has('members')) set(members, null)
    if (!loadingPickers.has('epics')) set(openEpics, null)
  }
  if (!pickersLoadedAt) pickersLoadedAt = Date.now()
  if (!read(members)) {
    loadPicker('members', () => request('shortcut.members'), (answer: { members: WorkspaceMember[] }) => set(members, answer.members))
  }
  if (!read(openEpics)) {
    loadPicker('epics', () => request('shortcut.epics'), (answer: { epics: StoryEpic[] }) => set(openEpics, answer.epics))
  }
}

function PickerStatus({ kind }: { kind: 'members' | 'epics' }) {
  if ((kind === 'members' ? read(members) : read(openEpics)) !== null) return null
  const failed = read(pickerErrors)[kind]
  if (!failed) return <Text muted size="xs">{`Loading ${kind}…`}</Text>
  return (
    <Row gap="xs" align="center">
      <Text tone="danger" size="xs" truncate>
        {`Couldn't load ${kind}.`}
      </Text>
      <Button size="xs" variant="ghost" icon="refresh" onPress={loadPickers}>
        Retry
      </Button>
    </Row>
  )
}

function editStory(edit: Omit<StoryEdit, 'id'>, done: string): Promise<void> {
  return storyAction('details', async (story) => {
    await writeStory('shortcut.editStory', { id: story.id, ...edit }, done)
    if (edit.addOwner || edit.removeOwner || edit.epicId !== undefined) void loadStories()
  })
}

function startDescriptionEdit(story: StoryDetail): void {
  set(descriptionDraft, { storyId: story.id, base: story.description, text: story.description })
}

function saveDraft<D>(draftAtom: Atom<D | null>, unchanged: (draft: D) => boolean, write: (draft: D) => Promise<unknown>): Promise<void> {
  at('content')
  const draft = read(draftAtom)
  if (!draft) return Promise.resolve()
  if (unchanged(draft)) {
    set(draftAtom, null)
    return Promise.resolve()
  }
  return run(async () => {
    await write(draft)
    set(draftAtom, null)
  })
}

function saveDescription(): Promise<void> {
  return saveDraft(
    descriptionDraft,
    (draft) => draft.text === draft.base,
    (draft) => writeStory('shortcut.editStory', { id: draft.storyId, description: { from: draft.base, to: draft.text } }, 'Description saved.')
  )
}

function assignToMe(): Promise<void> {
  return storyAction('top', async (story) => {
    await writeStory('shortcut.assignToMe', { id: story.id }, 'Assigned to you.')
    void loadStories()
  })
}

function postComment(): Promise<void> {
  return storyAction(
    'content',
    async (story) => {
      const text = read(commentDraft)
      const user = read(connection)?.user
      const pending = user
        ? { id: -Date.now(), author: user.name, authorId: user.id, createdAt: new Date().toISOString(), text: text.trim() }
        : null
      set(commentDraft, '')
      postingComment = story.id
      try {
        await optimistically(story, pending ? { ...story, comments: [...story.comments, pending] } : story, () =>
          writeStory('shortcut.comment', { id: story.id, text }, 'Comment posted.')
        )
      } catch (e) {
        if (read(detail)?.id === story.id) {
          const now = read(commentDraft)
          set(commentDraft, now ? `${text}\n${now}` : text)
        }
        throw e
      } finally {
        postingComment = null
      }
    },
    () => read(busy)
  )
}

function saveComment(): Promise<void> {
  return saveDraft(
    commentEdit,
    (edit) => edit.text.trim() === edit.base.trim(),
    (edit) => writeStory('shortcut.editComment', { id: edit.storyId, commentId: edit.commentId, from: edit.base, to: edit.text }, 'Comment updated.')
  )
}

function deleteComment(commentId: number): Promise<void> {
  return storyAction('content', async (story) => {
    await writeStory('shortcut.deleteComment', { id: story.id, commentId }, 'Comment deleted.')
    set(commentDeleting, null)
  })
}

function changeLink(name: 'shortcut.link' | 'shortcut.unlink' | 'shortcut.ignoreMatch', input: { branch: string; displayName: string; storyId?: number }, done: string): Promise<void> {
  at('workspace')
  return run(async () => {
    const answer = (await request(name as never, input as never)) as { story: WorkspaceStory | null }
    if (currentBranch() === shortBranch(input.branch)) setWorkspaceStory(answer.story)
    const shown = read(storyWorkspaces)
    if (name !== 'shortcut.link' && shown) {
      const gone = (w: LinkedWorkspace) => w.branch === shortBranch(input.branch) && (name === 'shortcut.ignoreMatch' ? w.source !== 'link' : w.source === 'link')
      set(storyWorkspaces, { ...shown, workspaces: shown.workspaces.filter((w) => !gone(w)) })
    }
    say(done)
    await reloadOpenWorkspaces()
  })
}

function linkCurrent(storyId: number): Promise<void> {
  const ws = read(workspace)
  if (!ws) return Promise.resolve()
  return changeLink('shortcut.link', { ...ws, storyId }, `Linked sc-${storyId} to ${ws.displayName}.`)
}

function unlinkCurrent(): Promise<void> {
  const ws = read(workspace)
  return ws ? unlinkWorkspace(ws) : Promise.resolve()
}

function unlinkWorkspace(target: { branch: string; displayName: string }): Promise<void> {
  return changeLink('shortcut.unlink', { branch: target.branch, displayName: target.displayName }, `Unlinked ${target.displayName}.`)
}

function ignoreMatch(target: LinkedWorkspace): Promise<void> {
  const story = read(detail)
  if (!story || !target.branch) return Promise.resolve()
  return changeLink(
    'shortcut.ignoreMatch',
    { branch: target.branch, displayName: target.displayName, storyId: story.id },
    `Unlinked ${target.displayName}. Link it again from that workspace to undo.`
  )
}

function startWorkspace(): Promise<void> {
  return storyAction('workspace', async (story) => {
    update(startingStories, (ids) => [...ids.filter((id) => id !== story.id), story.id])
    try {
      await request(
        'shortcut.startWorkspace',
        {
          storyId: story.id,
          orcaProjectId: read(launchProject),
          agent: read(launchAgent) === 'none' ? null : read(launchAgent),
          activate: read(launchActivate)
        }
      )
    } catch (e) {
      if (readErrorCode(e).code !== 'start_in_progress') finishStart(story.id)
      throw e
    }
    set(startAnother, false)
    startTimers.set(
      story.id,
      setTimeout(() => {
        finishStart(story.id)
        fail(`Orca didn't report back on the workspace for sc-${story.id}. Check Orca's workspace list before starting it again.`, 'workspace', startOwner(story.id))
      }, START_REPORT_TIMEOUT_MS)
    )
  })
}

function startOwner(storyId: number): number | null {
  return read(detail)?.id === storyId ? storyId : null
}

const START_REPORT_TIMEOUT_MS = 22 * 60_000
const startTimers = new Map<number, ReturnType<typeof setTimeout>>()

function finishStart(storyId: number): void {
  clearTimeout(startTimers.get(storyId))
  startTimers.delete(storyId)
  update(startingStories, (ids) => ids.filter((id) => id !== storyId))
}

export function setup(ctx: PanelContext): void {
  viewSync = { writes: Promise.resolve(), pending: 0 }
  set(searchQuery, '')
  adoptViews(read(storedViews))
  migrateMoveOnStart()
  set(searchDraft, activeView().query)
  set(searchQuery, activeView().query)
  workspaceSeen = false
  statusError = ownedError()
  stopStatusRetry()
  pending = 0
  userOpening = 0
  postingComment = null
  cancelPickerLoads()
  void request('shortcut.startsInProgress').then(
    ({ storyIds }) => update(startingStories, (ids) => [...new Set([...ids, ...storyIds])]),
    () => undefined
  )
  ctx.subscriptions.push(
    on('workspace.changed', ({ context }) => {
      const prev = read(workspace)
      const next = context ? { branch: context.branch, displayName: context.displayName } : null
      const first = !workspaceSeen
      workspaceSeen = true
      if (prev?.branch === next?.branch && prev?.displayName === next?.displayName) return
      set(workspace, next)
      void (first ? loadWorkspaceStory() : followSwitch())
      if (read(connection)?.configured) void loadProjects(true)
    }),
    on('workspace.removed', ({ workspaceListId }) => {
      if (!workspaceListId || !read(storyWorkspaces)?.workspaces.some((w) => w.id === workspaceListId)) return
      linksVersion += 1
      void reloadOpenWorkspaces()
    }),
    on('agent.status.changed', ({ workspaceListId }) => {
      const shown = read(storyWorkspaces)
      if (!workspaceListId || !shown || shown.storyId !== read(detail)?.id) return
      if (!shown.workspaces.some((w) => w.id === workspaceListId) || agentRefresh) return
      agentRefresh = setTimeout(() => {
        agentRefresh = undefined
        void refreshAgentStatus()
      }, AGENT_REFRESH_MS)
    }),
    plugin.on('shortcut.storyChanged', ({ id, cached }) => {
      if (read(busy) || read(detail)?.id !== id) return
      void reloadStory(id, !cached).catch(() => undefined)
    }),
    plugin.on('shortcut.linksChanged', ({ branch }) => {
      linksVersion += 1
      if (currentBranch() === shortBranch(branch)) void loadWorkspaceStory()
      void reloadOpenWorkspaces()
    }),
    plugin.on('shortcut.workspaceStarted', (started) => {
      finishStart(started.storyId)
      linksVersion += 1
      void loadStoryWorkspaces(started.storyId)
      if (started.branch && currentBranch() === shortBranch(started.branch)) void loadWorkspaceStory()
      const label = started.displayName ?? started.name
      at('workspace', startOwner(started.storyId))
      if (started.warning) set(error, started.warning)
      say(`Created workspace ${label}${started.branch ? ` on ${started.branch}` : ''}.${started.movedTo ? ` Moved sc-${started.storyId} to ${started.movedTo}.` : ''}`)
      if (started.movedTo) void loadStories()
    }),
    plugin.on('shortcut.workspaceFailed', (failed) => {
      finishStart(failed.storyId)
      say(null)
      fail(`Could not create ${failed.name}: ${errorText({ code: failed.errorCode, message: failed.errorDetail })}`, 'workspace', startOwner(failed.storyId))
    })
  )
  ctx.subscriptions.push(
    {
      dispose: () => {
        for (const timer of startTimers.values()) clearTimeout(timer)
        startTimers.clear()
        if (noticeTimer) clearTimeout(noticeTimer)
        noticeTimer = null
        clearTimeout(agentRefresh)
        agentRefresh = undefined
        stopStatusRetry()
      }
    },
    settings.onDidChange(({ key }) => {
      if (key === 'openLinksIn') void loadLinkTarget()
      if (key === 'followWorkspace') void loadFollowWorkspace()
    }),
    storage.onDidChange(({ key }) => {
      if (key === OPEN_REQUEST_KEY) void takeOpenRequest()
      if (key === VIEWS_KEY && viewSync.pending === 0) {
        const sync = viewSync
        void storage.get(VIEWS_KEY).then(
          (value) => {
            if (sync === viewSync && sync.pending === 0) adoptViews(value)
          },
          () => undefined
        )
      }
    })
  )
  void loadLinkTarget()
  void loadFollowWorkspace()
  void request('shortcut.status').then(afterStatus, showError)
}

function Messages({ area }: { area?: MessageArea }) {
  const err = read(error)
  const info = read(notice)
  if (!err && !info) return null
  const place = read(messagePlace)
  const shown = read(detail)
  if (place.story !== null && place.story !== shown?.id) return null
  if (area && shown && place.area !== area) return null
  return (
    <Stack gap="xs">
      {err ? (
        <Callout tone="danger" icon="error" title="Something went wrong">
          {err}
        </Callout>
      ) : null}
      {info ? (
        <Row gap="xs" align="center">
          <Text tone="success" size="sm">
            ✓
          </Text>
          <Text tone="success" size="sm">
            {info}
          </Text>
        </Row>
      ) : null}
    </Stack>
  )
}

function ConnectForm() {
  return (
    <Stack gap="md">
      <Heading level={2}>Connect Shortcut</Heading>
      <Text muted size="sm">
        Create an API token in Shortcut → Settings → API Tokens. Leave "read-only" unchecked so you can change
        stories from Orca. Orca stores the token encrypted.
      </Text>
      <Input
        label="API token"
        type="password"
        value={read(tokenDraft)}
        onChange={(v) => set(tokenDraft, v)}
        onSubmit={() => void connect()}
      />
      <Button icon="link" disabled={read(busy) || !read(tokenDraft).trim()} onPress={connect}>
        Connect
      </Button>
      <Messages />
    </Stack>
  )
}

function linkSourceText(linked: WorkspaceStory): string {
  if (linked.source === 'branch') return 'linked by branch name'
  if (linked.source === 'pr') return linked.pullRequest ? `linked by PR #${linked.pullRequest}` : 'linked by its PR'
  return 'linked'
}

function WorkspaceCard() {
  const ws = read(workspace)
  if (!ws) return null
  const linked = read(workspaceStory)
  const known = linked ? read(stories)?.find((s) => s.id === linked.storyId) : undefined
  return (
    <Card>
      <Stack gap="sm">
        <List label="Current workspace">
          <ListItem icon="folder">
            <Stack gap="none">
              <Text size="sm" weight="medium" truncate>
                {ws.displayName}
              </Text>
              <Text muted size="xs" truncate>
                {shortBranch(ws.branch)}
              </Text>
            </Stack>
          </ListItem>
        </List>
        {linked ? (
          <Row justify="between" align="center" gap="sm">
            <Box grow minWidth={0}>
              <List label="Linked story">
                <ListItem icon={typeIcon(known?.type)} onPress={() => openStory(linked.storyId)}>
                  <Stack gap="none">
                    <Text size="sm" truncate>
                      {known ? `sc-${known.id} ${known.name}` : `sc-${linked.storyId}`}
                    </Text>
                    <Text muted size="xs" truncate>
                      {[known?.stateName, linkSourceText(linked)].filter(Boolean).join(' · ')}
                    </Text>
                    {linked.otherStoryIds?.length ? (
                      <Text muted size="xs" truncate>
                        {`Also ${storyRefs(linked.otherStoryIds)}`}
                      </Text>
                    ) : null}
                  </Stack>
                </ListItem>
              </List>
            </Box>
            <Box direction="row" gap="xs" align="center" shrink={false}>
              <Button size="xs" variant="outline" onPress={() => openStory(linked.storyId)}>
                Open
              </Button>
              {linked.source === 'link' ? (
                <IconButton size="xs" icon="close" label="Unlink story" tooltip="Remove this link" onPress={unlinkCurrent} />
              ) : null}
            </Box>
          </Row>
        ) : (
          <Stack gap="xs">
            <Text size="sm" weight="medium">
              No Shortcut story linked
            </Text>
            <Text muted size="xs">
              Open a story below and use "Link this workspace", or start a workspace from it.
            </Text>
          </Stack>
        )}
      </Stack>
    </Card>
  )
}

const NO_EPIC = 'No epic'

function groupStories(list: StorySummary[]): { key: string; title: string; stories: StorySummary[] }[] {
  const groups = new Map<string, { key: string; title: string; stories: StorySummary[] }>()
  for (const s of list) {
    const key = s.epic ? `epic-${s.epic.id}` : 'none'
    const group = groups.get(key) ?? { key, title: s.epic?.name ?? NO_EPIC, stories: [] }
    group.stories.push(s)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) =>
    a.key === 'none' ? 1 : b.key === 'none' ? -1 : byName(a.title, b.title)
  )
}

function ownersText(s: StorySummary): string | undefined {
  const me = read(connection)?.user?.name
  if (s.owners.length > 0 && s.owners.every((o) => o === me)) return undefined
  return s.owners.length ? s.owners.join(', ') : 'Unowned'
}

const TYPE_ICON: Record<string, 'bug' | 'puzzle' | 'wrench'> = { bug: 'bug', feature: 'puzzle', chore: 'wrench' }

function typeIcon(type: string | undefined): 'bug' | 'puzzle' | 'wrench' | 'file-text' {
  return (type && TYPE_ICON[type]) || 'file-text'
}

function stateTone(story: Pick<StorySummary, 'stateName' | 'stateType'>): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  const name = story.stateName.toLowerCase()
  if (story.stateType === 'done') return 'success'
  if (name.includes('block') && !name.includes('unblock')) return 'danger'
  if (name.includes('wait') || name.includes('hold')) return 'warning'
  if (story.stateType === 'started') return 'accent'
  return 'neutral'
}

function StateText({ story }: { story: StorySummary }) {
  const tone = stateTone(story)
  if (tone === 'neutral') {
    return (
      <Text muted size="xs">
        {story.stateName}
      </Text>
    )
  }
  return (
    <Text tone={tone} size="xs" weight="medium">
      {story.stateName}
    </Text>
  )
}

function StoryItems({ list, label }: { list: StorySummary[]; label: string }) {
  return (
    <List label={label}>
      {list.map((s) => (
        <StoryRow s={s} />
      ))}
    </List>
  )
}

function StoryRow({ s }: { s: StorySummary }) {
  const owners = ownersText(s)
  return (
    <ListItem
      icon={typeIcon(s.type)}
      current={read(workspaceStory)?.storyId === s.id}
      disabled={read(busy)}
      onPress={() => openStory(s.id)}
    >
      <Stack gap="none">
        <Text size="sm" truncate>
          {s.name}
        </Text>
        <Text size="xs" truncate>
          <Text muted size="xs">{`sc-${s.id} · `}</Text>
          <StateText story={s} />
          {owners ? <Text muted size="xs">{` · ${owners}`}</Text> : null}
        </Text>
      </Stack>
    </ListItem>
  )
}

function submitSearch(): void {
  const query = read(searchDraft).trim()
  if (!query) {
    resetSearch()
    return
  }
  set(searchQuery, query)
  set(searchDraft, query)
  set(newViewName, null)
  void loadStories()
}

function CollapseAllButton({ keys }: { keys: string[] }) {
  const allCollapsed = keys.every((k) => read(collapsedEpics).includes(k))
  return (
    <IconButton
      size="xs"
      variant="ghost"
      icon={allCollapsed ? 'expand' : 'collapse'}
      label={allCollapsed ? 'Expand all epics' : 'Collapse all epics'}
      tooltip={allCollapsed ? 'Expand all epics' : 'Collapse all epics'}
      onPress={() => set(collapsedEpics, allCollapsed ? [] : keys)}
    />
  )
}

const SEARCH_HELP_URL = 'https://help.shortcut.com/hc/en-us/articles/360000046646'

const MAX_SHOWN_STORIES = 300

function StoryList() {
  const all = read(stories)
  const list = all && all.length > MAX_SHOWN_STORIES ? all.slice(0, MAX_SHOWN_STORIES) : all
  const capped = Boolean(all && all.length >= MAX_SHOWN_STORIES)
  const edited = searchEdited()
  const pending = read(searchDraft).trim() !== read(searchQuery).trim()
  const rejected = read(queryError)?.message
  const savable = searchSavable()
  const groups = list && list.length > 0 ? groupStories(list) : []
  return (
    <Stack gap="md">
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Select
            label="View"
            labelHidden
            value={activeView().id}
            options={savedViews().map((v) => ({ value: v.id, label: v.name }))}
            onChange={showView}
          />
          <Row gap="xs" align="center">
            <IconButton
              size="xs"
              variant={read(managingViews) ? 'solid' : 'ghost'}
              icon="layers"
              label="Manage views"
              disabled={!accountKnown()}
              onPress={() => {
                if (read(managingViews)) {
                  set(renaming, null)
                  set(confirmingDelete, null)
                }
                update(managingViews, (open) => !open)
              }}
            />
            {groups.length > 0 ? <CollapseAllButton keys={groups.map((g) => g.key)} /> : null}
            {read(loadingList) || read(busy) ? (
              <Spinner label="Loading" labelHidden />
            ) : (
              <IconButton size="xs" variant="ghost" icon="refresh" label="Refresh" onPress={loadStories} />
            )}
          </Row>
        </Row>
        {read(managingViews) && accountKnown() ? <ViewManager /> : null}
        <Input
          label="Search stories"
          labelHidden
          type="search"
          placeholder="Shortcut search, then Enter"
          invalid={Boolean(rejected) && !pending}
          value={read(searchDraft)}
          onChange={(value) => set(searchDraft, value)}
          onSubmit={submitSearch}
        />
        {pending ? (
          <Text muted size="xs">
            Press Enter to search.
          </Text>
        ) : rejected ? (
          <Text tone="danger" size="xs">
            {`Shortcut rejected this search: ${rejected}`}
          </Text>
        ) : null}
        {edited ? (
          <Row gap="sm" align="center" justify="between" wrap>
            <Text muted size="xs">
              Unsaved changes
            </Text>
            <Row gap="xs" align="center">
              <Button size="xs" variant="ghost" disabled={!savable} tooltip={`Save this search to ${activeView().name}`} onPress={saveSearchToView}>
                Update view
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={!savable}
                tooltip="Save this search as a new view"
                onPress={() => update(newViewName, (name) => (name === null ? '' : null))}
              >
                Save as new view
              </Button>
              <Button size="xs" variant="ghost" tooltip={`Go back to ${activeView().name}`} onPress={resetSearch}>
                Discard
              </Button>
            </Row>
          </Row>
        ) : null}
        {edited && savable && read(newViewName) !== null ? (
          <ViewForm
            label="New view name"
            placeholder="Name the new view"
            name={read(newViewName) ?? ''}
            taken={nameTaken(read(newViewName) ?? '', null)}
            onChange={(name) => set(newViewName, name)}
            onSave={saveNewView}
            onCancel={() => set(newViewName, null)}
          />
        ) : null}
      </Stack>
      <Stack gap="sm">
        {!list && !rejected && (read(loadingList) || (!queryReady(appliedQuery()) && !read(connection)?.errorCode)) ? <Spinner label="Loading stories" /> : null}
        {rejected && !list ? (
          <EmptyState icon="warning" title="Shortcut couldn't run this search" description={edited ? 'Fix the search and press Enter, or discard it.' : 'Fix the search, press Enter, then update the view.'} />
        ) : null}
        {list && list.length === 0 ? (
          <EmptyState icon="flag" title="No stories" description="Nothing matches this search.">
            {edited ? <Link onPress={() => openUrl(SEARCH_HELP_URL)}>Check the search against Shortcut's operator guide</Link> : null}
          </EmptyState>
        ) : null}
        {groups.length > 0
          ? groups.map((group) => (
              <Collapsible
                title={`${group.title} · ${group.stories.length}`}
                open={!read(collapsedEpics).includes(group.key)}
                onChange={(open) =>
                  update(collapsedEpics, (keys) => (open ? keys.filter((k) => k !== group.key) : [...keys.filter((k) => k !== group.key), group.key]))
                }
              >
                <StoryItems list={group.stories} label={group.title} />
              </Collapsible>
            ))
          : null}
        {list && list.length > 0 ? (
          <Row gap="sm" align="center" justify="between">
            <Text muted size="xs">
              {read(total) > list.length ? `Showing ${list.length} of ${read(total)} stories.${capped ? ' Narrow the search to see the rest.' : ''}` : `${list.length} ${list.length === 1 ? 'story' : 'stories'}.`}
            </Text>
            {read(nextPage) && !capped ? (
              <Button size="xs" variant="ghost" disabled={read(loadingMore) || read(loadingList)} onPress={loadMoreStories}>
                {read(loadingMore) ? 'Loading…' : 'Show more'}
              </Button>
            ) : null}
          </Row>
        ) : null}
      </Stack>
    </Stack>
  )
}

function ViewManager() {
  const list = savedViews()
  const editing = read(renaming)
  const active = activeView().id
  return (
    <Card title="Views">
      <Stack gap="md">
        {list.map((v, i) =>
          v.id === editing?.id ? (
            <ViewForm
              label="View name"
              placeholder="View name"
              name={editing.name}
              taken={nameTaken(editing.name, v.id)}
              onChange={(name) => set(renaming, { id: v.id, name })}
              onSave={renameView}
              onCancel={() => set(renaming, null)}
            />
          ) : (
            <Stack gap="xs">
              <Row gap="sm" align="center" justify="between">
                <Text size="sm" weight={v.id === active ? 'semibold' : 'regular'} truncate>
                  {v.name}
                </Text>
                {read(confirmingDelete) === v.id ? (
                  <Row gap="xs" align="center">
                    <Button size="xs" variant="solid" tone="danger" onPress={() => deleteView(v.id)}>
                      Delete
                    </Button>
                    <Button size="xs" variant="ghost" onPress={() => set(confirmingDelete, null)}>
                      Keep
                    </Button>
                  </Row>
                ) : (
                  <Row gap="xs" align="center">
                    {v.id === active && list.length > 1 ? (
                      <IconButton size="xs" variant="ghost" icon="collapse" label={`Move ${v.name} up`} tooltip="Move up" disabled={i === 0} onPress={() => moveView(v.id, -1)} />
                    ) : null}
                    {v.id === active && list.length > 1 ? (
                      <IconButton
                        size="xs"
                        variant="ghost"
                        icon="expand"
                        label={`Move ${v.name} down`}
                        tooltip="Move down"
                        disabled={i === list.length - 1}
                        onPress={() => moveView(v.id, 1)}
                      />
                    ) : null}
                    <IconButton size="xs" variant="ghost" icon="edit" label={`Rename ${v.name}`} tooltip="Rename" onPress={() => set(renaming, { id: v.id, name: v.name })} />
                    <IconButton size="xs" variant="ghost" icon="copy" label={`Copy the search of ${v.name}`} tooltip="Copy search" onPress={() => copyViewSearch(v)} />
                    <IconButton
                      size="xs"
                      variant="ghost"
                      tone="danger"
                      icon="delete"
                      label={`Delete ${v.name}`}
                      tooltip={list.length === 1 ? 'Delete, going back to the default view' : 'Delete'}
                      onPress={() => set(confirmingDelete, v.id)}
                    />
                  </Row>
                )}
              </Row>
              <Text muted size="xs">
                {v.query}
              </Text>
            </Stack>
          )
        )}
      </Stack>
    </Card>
  )
}

function ViewForm(props: {
  label: string
  placeholder: string
  name: string
  taken: boolean
  onChange: (name: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  return (
    <Stack gap="xs">
      <Row gap="sm" align="center">
        <Input label={props.label} labelHidden placeholder={props.placeholder} maxLength={80} invalid={props.taken} value={props.name} onChange={props.onChange} onSubmit={props.onSave} />
        <Button size="sm" variant="solid" disabled={!props.name.trim() || props.taken} onPress={props.onSave}>
          Save
        </Button>
        <IconButton size="xs" variant="ghost" icon="close" label="Cancel" onPress={props.onCancel} />
      </Row>
      {props.taken ? (
        <Text tone="danger" size="xs">
          A view with this name already exists.
        </Text>
      ) : null}
    </Stack>
  )
}

function workspaceSourceText(item: LinkedWorkspace): string {
  if (item.source === 'branch') return 'Linked by branch name'
  if (item.source === 'link') return 'Linked manually'
  return item.pullRequest ? `Linked by PR #${item.pullRequest}` : 'Linked by its branch in Shortcut'
}

const AGENT_BADGE: Record<NonNullable<LinkedWorkspace['agent']>, { text: string; tone: 'accent' | 'warning' | 'success' }> = {
  working: { text: 'Agent working', tone: 'accent' },
  permission: { text: 'Needs permission', tone: 'warning' },
  done: { text: 'Agent done', tone: 'success' }
}

function LinkedWorkspaceRow({ item }: { item: LinkedWorkspace }) {
  const agent = item.agent ? AGENT_BADGE[item.agent] : null
  const isCurrent = item.branch === currentBranch()
  return (
    <Row justify="between" align="center" gap="sm">
      <Box grow minWidth={0}>
        <List label={item.displayName}>
          <ListItem icon="folder">
            <Stack gap="none">
              <Text size="sm" weight="medium" truncate>
                {item.displayName}
              </Text>
              <Text muted size="xs" truncate>
                {item.branch}
              </Text>
              <Text muted size="xs">
                {workspaceSourceText(item)}
              </Text>
              {agent ? <Badge tone={agent.tone}>{agent.text}</Badge> : null}
            </Stack>
          </ListItem>
        </List>
      </Box>
      <Box direction="row" gap="xs" align="center" shrink={false}>
        {isCurrent ? (
          <Badge tone="success">Current</Badge>
        ) : (
          <Button size="xs" variant="outline" icon="next" disabled={read(busy)} onPress={() => openWorkspace(item)}>
            Switch to it
          </Button>
        )}
        {item.source === 'link' || item.branch ? (
          <IconButton
            size="xs"
            icon="close"
            label={`Unlink ${item.displayName}`}
            tooltip="Remove this link"
            disabled={read(busy)}
            onPress={() => (item.source === 'link' ? unlinkWorkspace(item) : ignoreMatch(item))}
          />
        ) : null}
      </Box>
    </Row>
  )
}

function canLinkCurrent(linked: LinkedWorkspace[]): boolean {
  const branch = currentBranch()
  return Boolean(branch) && !linked.some((w) => w.branch === branch)
}

const startAnother = atom(false)
const legacyMoveOnStart = atom<boolean | null>('shortcut.moveOnStart', null, { persist: 'plugin' })

function migrateMoveOnStart(): void {
  if (read(legacyMoveOnStart) === null) return
  const wasOff = read(legacyMoveOnStart) === false
  void (wasOff ? settings.set('moveOnStart', false) : Promise.resolve()).then(
    () => set(legacyMoveOnStart, null),
    () => undefined
  )
}

function StartWorkspaceForm() {
  return (
    <Stack gap="md">
      <Stack gap="sm">
        <Text muted size="xs">
          A worktree with the story's ID in its branch, and an agent briefed on the story.
        </Text>
        {read(projects).length > 0 ? (
          <Select
            label="Orca project"
            value={read(launchProject)}
            options={read(projects).map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => {
              set(launchProject, v)
              projectPicked = true
            }}
          />
        ) : (
          <Text muted size="sm">{read(projectsError) ?? 'No Orca projects found.'}</Text>
        )}
        <Select label="Agent" value={read(launchAgent)} options={AGENTS} onChange={(v) => set(launchAgent, v)} />
      </Stack>
      <Row gap="md" align="center" justify="between" wrap>
        <Button icon="rocket" disabled={read(busy) || !read(launchProject)} onPress={startWorkspace}>
          Start workspace
        </Button>
        <Switch label="Switch to it" checked={read(launchActivate)} onChange={(v) => set(launchActivate, v)} />
      </Row>
    </Stack>
  )
}

function StoryWorkspaceSection({ story }: { story: StoryDetail }) {
  const known = read(storyWorkspaces)
  if (!known || known.storyId !== story.id) return <Spinner label="Checking for a linked workspace" />
  const creating = read(startingStories).includes(story.id)
  const linked = known.workspaces
  return (
    <Stack gap="sm">
      <Heading level={3}>{linked.length > 1 ? 'Workspaces' : 'Workspace'}</Heading>
      {known.error ? (
        <Callout tone="warning" icon="warning">
          {`Couldn't check which workspaces belong to this story (${known.error}). One may already exist.`}
        </Callout>
      ) : null}
      {linked.map((w) => (
        <LinkedWorkspaceRow item={w} />
      ))}
      {creating ? (
        <Stack gap="xs">
          <Spinner label={`Creating ${workspaceNameFor(story)}`} />
          <Text muted size="xs">
            Orca is creating the worktree{read(launchAgent) === 'none' ? '' : ' and starting the agent'}. This can take a minute.
          </Text>
        </Stack>
      ) : linked.length === 0 || read(startAnother) ? (
        <StartWorkspaceForm />
      ) : null}
      <WorkspaceActions story={story} linked={linked} creating={creating} />
    </Stack>
  )
}

function WorkspaceActions({ story, linked, creating }: { story: StoryDetail; linked: LinkedWorkspace[]; creating: boolean }) {
  const ws = read(workspace)
  const canLink = Boolean(ws) && canLinkCurrent(linked)
  const canStartAnother = linked.length > 0 && !creating
  if (!canLink && !canStartAnother) return null
  const other = read(workspaceStory)
  const replaces = canLink && other && other.storyId !== story.id ? `Linking replaces ${ws?.displayName}'s link to sc-${other.storyId}.` : null
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap>
        {canLink && ws ? (
          <Button size="xs" variant="ghost" icon="link" tooltip={`Link ${ws.displayName} to this story`} disabled={read(busy)} onPress={() => linkCurrent(story.id)}>
            Link this workspace
          </Button>
        ) : null}
        {canStartAnother ? (
          <Button size="xs" variant="ghost" icon={read(startAnother) ? 'collapse' : 'add'} disabled={read(busy)} onPress={() => update(startAnother, (v) => !v)}>
            {read(startAnother) ? 'Cancel new workspace' : 'Start another'}
          </Button>
        ) : null}
      </Row>
      {replaces ? (
        <Text muted size="xs">
          {replaces}
        </Text>
      ) : null}
    </Stack>
  )
}

function dueBadge(deadline: string | null): { text: string; tone: 'neutral' | 'warning' | 'danger' } | null {
  if (!deadline) return null
  const due = Date.parse(deadline)
  if (Number.isNaN(due)) return null
  const day = new Date(due).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const days = (due - Date.now()) / 86_400_000
  if (days < 0) return { text: `Overdue · ${day}`, tone: 'danger' }
  return { text: `Due ${day}`, tone: days <= 3 ? 'warning' : 'neutral' }
}

const PR_STATUS: Record<StoryDetail['pullRequests'][number]['status'], { tone: 'accent' | 'warning' | 'success' | 'danger'; label: string }> = {
  open: { tone: 'accent', label: 'Open' },
  draft: { tone: 'warning', label: 'Draft' },
  merged: { tone: 'success', label: 'Merged' },
  closed: { tone: 'danger', label: 'Closed' }
}

const linkTarget = atom<'browser' | 'orca'>('browser')

const loadLinkTarget = () => loadSetting(linkTarget, 'openLinksIn', (value) => (value === 'orca' ? 'orca' : 'browser'), 'browser')

function openUrl(url: string | null | undefined): void {
  if (!url) return
  at('top')
  if (read(linkTarget) === 'orca') {
    void request('shortcut.openInOrca', { url }).catch(showError)
    return
  }
  void shell.openExternal(url).then(
    (result) => {
      if (!result.opened && result.reason !== 'cancelled') set(error, "Orca couldn't open the link in your browser.")
    },
    showError
  )
}

const storyTab = atom('shortcut.storyTab', 'description', { persist: 'plugin' })

function toggleTask(taskId: number, complete: boolean): Promise<void> {
  return storyAction('tasks', (story) => writeStory('shortcut.setTask', { id: story.id, taskId, complete }, 'Task updated.', false))
}

function copyStoryLink(story: StoryDetail): void {
  at('top')
  void request('shortcut.copy', { text: story.url }).then(
    () => say('Story link copied.'),
    showError
  )
}

function StoryHeader({ story }: { story: StoryDetail }) {
  const eyebrow = [`sc-${story.id}`, ...(story.estimate !== null ? [`${story.estimate} pts`] : [])].join(' · ')
  const typeName = story.type ? story.type[0].toUpperCase() + story.type.slice(1) : 'Story'
  const due = dueBadge(story.deadline)
  const blockedByName = story.stateName.toLowerCase().includes('block')
  const user = read(connection)?.user
  return (
    <Stack gap="xs">
      <Row gap="sm" align="center" justify="between">
        <Row gap="xs" align="center">
          <Button size="sm" variant="ghost" icon={typeIcon(story.type)} tooltip={`Open ${typeName.toLowerCase()} in Shortcut`} onPress={() => openUrl(story.url)}>
            {eyebrow}
          </Button>
          <IconButton
            size="xs"
            variant="ghost"
            icon="copy"
            label="Copy story link"
            tooltip="Copy story link"
            onPress={() => copyStoryLink(story)}
          />
        </Row>
        <Text muted size="xs" truncate>
          updated <RelativeTime at={Date.parse(story.updatedAt)} />
        </Text>
      </Row>
      <Heading level={1}>{story.name}</Heading>
      <Row gap="xs" wrap>
        <Button
          size="xs"
          variant="solid"
          tone={stateTone(story)}
          icon={read(statePickerOpen) ? 'collapse' : 'expand'}
          tooltip="Change state"
          disabled={read(busy)}
          onPress={() => update(statePickerOpen, (open) => !open)}
        >
          {story.stateName}
        </Button>
        {story.blocked && !blockedByName ? <Badge tone="danger">Blocked</Badge> : null}
        {due ? <Badge tone={due.tone}>{due.text}</Badge> : null}
        {story.labels.map((l) => (
          <Badge>{l}</Badge>
        ))}
        {user && read(previewing) !== story.id && !story.ownerIds.includes(user.id) ? (
          <Button size="xs" variant="outline" icon="agent" disabled={read(busy)} onPress={assignToMe}>
            Assign to me
          </Button>
        ) : null}
      </Row>
      {read(statePickerOpen) ? <StatePicker story={story} /> : null}
    </Stack>
  )
}

function StatePicker({ story }: { story: StoryDetail }) {
  return (
    <List label="Workflow states">
      {story.workflowStates.map((s) => {
        const tone = stateTone({ stateName: s.name, stateType: s.type })
        const current = s.id === story.stateId
        return (
          <ListItem
            current={current}
            disabled={read(busy)}
            onPress={() => {
              set(statePickerOpen, false)
              if (!current) void setState(s.id)
            }}
          >
            {tone === 'neutral' ? <Text size="sm">{s.name}</Text> : <Text size="sm" tone={tone}>{s.name}</Text>}
          </ListItem>
        )
      })}
    </List>
  )
}

const TASKS_SHOWN = 5
const showAllTasks = atom(false)

function plainText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim()
}

function StoryTasks({ story }: { story: StoryDetail }) {
  if (story.tasks.length === 0) return null
  const done = story.tasks.filter((t) => t.complete).length
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={3}>Tasks</Heading>
        <Text muted size="xs">{`${done} of ${story.tasks.length}`}</Text>
      </Row>
      <Progress label="Tasks done" labelHidden value={Math.round((done / story.tasks.length) * 100)} />
      <Stack gap="md">
        {(read(showAllTasks) ? story.tasks : story.tasks.slice(0, TASKS_SHOWN)).map((t) => (
          <Checkbox
            label={clip(plainText(t.description), TASK_LABEL_SHOWN).text}
            checked={t.complete}
            disabled={read(busy)}
            onChange={(checked) => void toggleTask(t.id, checked)}
          />
        ))}
      </Stack>
      {story.tasks.length > TASKS_SHOWN ? (
        <Row>
          <Button size="xs" variant="ghost" icon={read(showAllTasks) ? 'collapse' : 'expand'} onPress={() => update(showAllTasks, (v) => !v)}>
            {read(showAllTasks) ? 'Show fewer tasks' : `Show all ${story.tasks.length} tasks`}
          </Button>
        </Row>
      ) : null}
    </Stack>
  )
}

function StoryCode({ story }: { story: StoryDetail }) {
  if (story.pullRequests.length === 0 && story.branches.length === 0) return null
  return (
    <Stack gap="xs">
      <Heading level={3}>Code</Heading>
      <List label="Pull requests and branches">
        {story.pullRequests.map((pr) => (
          <ListItem icon="branch" onPress={() => openUrl(pr.url)}>
            <Stack gap="none">
              <Text size="sm" truncate>
                {pr.title || `Pull request #${pr.number}`}
              </Text>
              <Text size="xs" truncate>
                <Text tone={PR_STATUS[pr.status].tone} size="xs" weight="medium">
                  {PR_STATUS[pr.status].label}
                </Text>
                <Text muted size="xs">{` · #${pr.number}`}</Text>
              </Text>
            </Stack>
          </ListItem>
        ))}
        {story.branches.map((b) => (
          <ListItem icon="branch" onPress={() => openUrl(b.url)}>
            <Stack gap="none">
              <Text size="sm" truncate>
                {b.name}
              </Text>
              <Text muted size="xs">
                Branch, no pull request yet
              </Text>
            </Stack>
          </ListItem>
        ))}
      </List>
    </Stack>
  )
}

const DESCRIPTION_SHOWN = 15_000
const COMMENTS_SHOWN = 20
const COMMENT_SHOWN = 4_000
const TASK_LABEL_SHOWN = 400

function charBytes(ch: string): number {
  const code = ch.codePointAt(0) ?? 0
  return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
}

function utf8Length(text: string): number {
  let bytes = 0
  for (const ch of text) bytes += charBytes(ch)
  return bytes
}

function prefixEnd(text: string, maxBytes: number): number {
  let bytes = 0
  let end = 0
  for (const ch of text) {
    bytes += charBytes(ch)
    if (bytes > maxBytes) break
    end += ch.length
  }
  return end
}

function fitEditable(text: string): string {
  if (text.length <= TEXT_EDITABLE / 3 || utf8Length(text) <= TEXT_EDITABLE) return text
  return text.slice(0, prefixEnd(text, TEXT_EDITABLE))
}

function editableMaxLength(text: string): number {
  return Math.max(text.length, TEXT_EDITABLE - (utf8Length(text) - text.length))
}

function clip(text: string, maxBytes: number): { text: string; clipped: boolean } {
  if (text.length <= maxBytes / 4 || utf8Length(text) <= maxBytes) return { text, clipped: false }
  return { text: `${text.slice(0, prefixEnd(text, maxBytes - 3)).trimEnd()}…`, clipped: true }
}

const TEXT_EDITABLE = 15_000

const storyText = memoLast((story: StoryDetail) => ({
  descriptionBytes: utf8Length(story.description),
  description: clip(story.description, DESCRIPTION_SHOWN),
  comments: new Map(story.comments.map((c) => [c.id, { bytes: utf8Length(c.text), text: clip(c.text, COMMENT_SHOWN).text }]))
}))

function TextEditor(props: {
  label: string
  rows: number
  value: string
  canSave: boolean
  onChange: (text: string) => void
  onSave: () => Promise<void>
  onCancel: () => void
  hint?: string
}) {
  return (
    <Stack gap="sm">
      <Textarea
        label={props.label}
        labelHidden
        rows={props.rows}
        value={props.value}
        maxLength={editableMaxLength(props.value)}
        disabled={read(busy)}
        onChange={(text) => props.onChange(fitEditable(text))}
        onSubmit={() => void props.onSave()}
      />
      <Row gap="sm" align="center">
        <Button size="sm" variant="solid" icon="check" disabled={read(busy) || !props.canSave} onPress={props.onSave}>
          Save
        </Button>
        <Button size="sm" variant="ghost" disabled={read(busy)} onPress={props.onCancel}>
          Cancel
        </Button>
        {props.hint ? (
          <Text muted size="xs">
            {props.hint}
          </Text>
        ) : null}
      </Row>
    </Stack>
  )
}

function DescriptionEditor({ draft }: { draft: { storyId: number; base: string; text: string } }) {
  return (
    <TextEditor
      label="Description"
      rows={14}
      value={draft.text}
      canSave
      onChange={(text) => set(descriptionDraft, { ...draft, text })}
      onSave={saveDescription}
      onCancel={() => set(descriptionDraft, null)}
      hint="Markdown · ⌘↩ saves"
    />
  )
}

function DescriptionEditButton({ story }: { story: StoryDetail }) {
  if (read(descriptionDraft)?.storyId === story.id || storyText(story).descriptionBytes > TEXT_EDITABLE) return null
  const label = story.description.trim() ? 'Edit description' : 'Add a description'
  return (
    <IconButton
      size="xs"
      variant="ghost"
      icon="edit"
      label={label}
      tooltip={label}
      disabled={read(busy)}
      onPress={() => startDescriptionEdit(story)}
    />
  )
}

function StoryDescription({ story }: { story: StoryDetail }) {
  const draft = read(descriptionDraft)
  if (draft?.storyId === story.id) return <DescriptionEditor draft={draft} />
  const shown = storyText(story).description
  return (
    <Stack gap="sm">
      {story.description.trim() ? <Markdown content={shown.text} /> : <Text muted size="sm">No description.</Text>}
      {shown.clipped ? (
        <Text muted size="xs">
          This description is long; open the story in Shortcut to read all of it.
        </Text>
      ) : null}
    </Stack>
  )
}

function CommentItem({ story, comment, mine }: { story: StoryDetail; comment: StoryDetail['comments'][number]; mine: boolean }) {
  const edit = read(commentEdit)
  const editing = edit?.storyId === story.id && edit.commentId === comment.id
  const deleting = read(commentDeleting) === comment.id
  const shownComment = storyText(story).comments.get(comment.id)!
  const editable = mine && shownComment.bytes <= TEXT_EDITABLE
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center" justify="between">
        <Row gap="xs" align="center">
          <Text size="sm" weight="medium">
            {comment.author}
          </Text>
          <Text muted size="xs">
            <RelativeTime at={Date.parse(comment.createdAt)} />
          </Text>
        </Row>
        {mine && comment.id > 0 && !editing && !deleting ? (
          <Row gap="none" align="center">
            {editable ? (
              <IconButton
                size="xs"
                variant="ghost"
                icon="edit"
                label="Edit comment"
                tooltip="Edit comment"
                disabled={read(busy) || edit !== null}
                onPress={() => set(commentEdit, { storyId: story.id, commentId: comment.id, base: comment.text, text: comment.text })}
              />
            ) : null}
            <IconButton
              size="xs"
              variant="ghost"
              icon="delete"
              label="Delete comment"
              tooltip="Delete comment"
              disabled={read(busy)}
              onPress={() => set(commentDeleting, comment.id)}
            />
          </Row>
        ) : null}
      </Row>
      {editing && edit ? (
        <TextEditor
          label="Edit comment"
          rows={4}
          value={edit.text}
          canSave={Boolean(edit.text.trim())}
          onChange={(text) => set(commentEdit, { ...edit, text })}
          onSave={saveComment}
          onCancel={() => set(commentEdit, null)}
        />
      ) : (
        <Markdown content={shownComment.text} />
      )}
      {deleting ? (
        <Row gap="sm" align="center">
          <Text size="sm">Delete this comment?</Text>
          <Button size="xs" variant="solid" tone="danger" icon="delete" disabled={read(busy)} onPress={() => deleteComment(comment.id)}>
            Delete
          </Button>
          <Button size="xs" variant="ghost" disabled={read(busy)} onPress={() => set(commentDeleting, null)}>
            Cancel
          </Button>
        </Row>
      ) : null}
    </Stack>
  )
}

function StoryComments({ story }: { story: StoryDetail }) {
  const me = read(connection)?.user?.id
  const edit = read(commentEdit)
  const recent = story.comments.slice(-COMMENTS_SHOWN)
  const editedOlder = edit?.storyId === story.id && !recent.some((c) => c.id === edit.commentId) ? story.comments.filter((c) => c.id === edit.commentId) : []
  const shown = [...editedOlder, ...recent]
  const older = story.comments.length - shown.length
  return (
    <Stack gap="md">
      {story.comments.length === 0 ? <Text muted size="sm">No comments yet.</Text> : null}
      {older > 0 ? (
        <Text muted size="xs">
          {`${older} older ${older === 1 ? 'comment is' : 'comments are'} in Shortcut.`}
        </Text>
      ) : null}
      {shown.map((c) => (
        <CommentItem story={story} comment={c} mine={Boolean(me && c.authorId === me)} />
      ))}
      <Textarea
        label="Add a comment"
        labelHidden
        placeholder="Add a comment…"
        rows={3}
        value={read(commentDraft)}
        maxLength={editableMaxLength(read(commentDraft))}
        onChange={(v) => set(commentDraft, fitEditable(v))}
      />
      <Row justify="end">
        <Button size="sm" icon="add" disabled={read(busy) || !read(commentDraft).trim()} onPress={postComment}>
          Post comment
        </Button>
      </Row>
    </Stack>
  )
}

function MetaRow({ label, children, fill }: { label: string; children: OrcaNode; fill?: boolean }) {
  return (
    <Row gap="sm" align={fill ? 'start' : 'center'}>
      <Box width={76} shrink={false} paddingY={fill ? 'xs' : undefined}>
        <Text muted size="sm">
          {label}
        </Text>
      </Box>
      {fill ? <Box grow>{children}</Box> : children}
    </Row>
  )
}

const SELECT_OPTIONS_MAX = 500
const LABEL_MAX = 900

function MembersCutNote({ story }: { story: StoryDetail }) {
  const { options, hidden } = ownerOptions(story, read(members) ?? NO_MEMBERS)
  if (!hidden) return null
  return (
    <Text muted size="xs">
      {`Only the first ${options.length} of ${options.length + hidden} members are listed (Orca's ${SELECT_OPTIONS_MAX}-item limit).`}
    </Text>
  )
}

const CURRENT_OWNERS = '__owners__'

function memoLast<A extends readonly unknown[], R>(compute: (...args: A) => R): (...args: A) => R {
  let lastArgs: A | null = null
  let last: R
  return (...args) => {
    if (!lastArgs || args.some((arg, i) => arg !== lastArgs?.[i])) {
      lastArgs = args
      last = compute(...args)
    }
    return last
  }
}

const ownerOptions = memoLast((story: StoryDetail, known: WorkspaceMember[]) => {
  const owners = new Set(story.ownerIds)
  const knownIds = new Set(known.map((m) => m.id))
  const missing = story.ownerIds.map((id, i) => ({ id, name: story.owners[i] ?? id })).filter((o) => !knownIds.has(o.id))
  const all = [...missing, ...known].sort((a, b) => Number(owners.has(b.id)) - Number(owners.has(a.id)))
  const options = all.slice(0, SELECT_OPTIONS_MAX - 1).map((m) => ({ value: m.id, label: `${owners.has(m.id) ? '✓ ' : ''}${m.name}` }))
  return { options, hidden: all.length - options.length }
})

const requesterOptions = memoLast((story: StoryDetail, all: WorkspaceMember[]) => {
  const current = story.requesterId
    ? [{ value: story.requesterId, label: all.find((m) => m.id === story.requesterId)?.name ?? story.requester ?? story.requesterId }]
    : []
  const others = all
    .filter((m) => m.id !== story.requesterId)
    .slice(0, SELECT_OPTIONS_MAX - current.length)
    .map((m) => ({ value: m.id, label: m.name }))
  return [...current, ...others]
})

const epicOptions = memoLast((story: StoryDetail, epics: StoryEpic[]) => {
  const current = story.epic && !epics.some((e) => e.id === story.epic?.id) ? [story.epic] : []
  const room = SELECT_OPTIONS_MAX - 1 - current.length
  const shown = epics.slice(0, room).sort((a, b) => byName(a.name, b.name))
  return {
    options: [{ value: NO_EPIC_VALUE, label: NO_EPIC }, ...[...current, ...shown].map((e) => ({ value: String(e.id), label: e.name }))],
    hidden: epics.length - shown.length
  }
})

const NO_MEMBERS: WorkspaceMember[] = []
const NO_EPICS: StoryEpic[] = []

function OwnersField({ story }: { story: StoryDetail }) {
  const loaded = read(members) !== null
  const owners = new Set(story.ownerIds)
  const { options } = ownerOptions(story, read(members) ?? NO_MEMBERS)
  return (
    <Select
      label="Owners"
      labelHidden
      placeholder={loaded ? 'Nobody' : 'Loading members…'}
      value={story.owners.length ? CURRENT_OWNERS : ''}
      options={story.owners.length ? [{ value: CURRENT_OWNERS, label: clip(story.owners.join(', '), LABEL_MAX).text, disabled: true }, ...options] : options}
      disabled={read(busy) || !loaded}
      onChange={(id) => {
        if (!id || id === CURRENT_OWNERS) return
        void (owners.has(id) ? editStory({ removeOwner: id }, 'Owner removed.') : editStory({ addOwner: id }, 'Owner added.'))
      }}
    />
  )
}

function RequesterField({ story }: { story: StoryDetail }) {
  const loaded = read(members) !== null
  return (
    <Select
      label="Requester"
      labelHidden
      placeholder={loaded ? 'Nobody' : 'Loading members…'}
      value={story.requesterId ?? ''}
      options={requesterOptions(story, read(members) ?? NO_MEMBERS)}
      disabled={read(busy) || !loaded}
      onChange={(id) => (id && id !== story.requesterId ? void editStory({ requesterId: id }, 'Requester changed.') : undefined)}
    />
  )
}

const NO_EPIC_VALUE = 'none'

function EpicField({ story }: { story: StoryDetail }) {
  const loaded = read(openEpics) !== null
  const { options, hidden } = epicOptions(story, read(openEpics) ?? NO_EPICS)
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center">
        <Box grow minWidth={0}>
          <Select
            label="Epic"
            labelHidden
            placeholder="Loading epics…"
            value={story.epic ? String(story.epic.id) : loaded ? NO_EPIC_VALUE : ''}
            options={options}
            disabled={read(busy) || !loaded}
            onChange={(v) => {
              const epicId = v === NO_EPIC_VALUE ? null : Number(v)
              if (!v || epicId === (story.epic?.id ?? null)) return
              void editStory({ epicId }, epicId === null ? 'Removed from its epic.' : 'Epic changed.')
            }}
          />
        </Box>
        {story.epic?.url ? (
          <IconButton
            size="xs"
            variant="ghost"
            icon="open-external"
            label="Open epic in Shortcut"
            tooltip="Open epic in Shortcut"
            onPress={() => openUrl(story.epic?.url)}
          />
        ) : null}
      </Row>
      <PickerStatus kind="epics" />
      {hidden > 0 ? (
        <Text muted size="xs">
          {`${hidden} open epics aren't listed (Orca's ${SELECT_OPTIONS_MAX}-item limit).`}
        </Text>
      ) : null}
    </Stack>
  )
}

function StoryMeta({ story }: { story: StoryDetail }) {
  return (
    <Stack gap="xs">
      <MetaRow label="Owners" fill>
        <Stack gap="none">
          <OwnersField story={story} />
          <PickerStatus kind="members" />
          <MembersCutNote story={story} />
        </Stack>
      </MetaRow>
      <MetaRow label="Requester" fill>
        <RequesterField story={story} />
      </MetaRow>
      <MetaRow label="Epic" fill>
        <EpicField story={story} />
      </MetaRow>
    </Stack>
  )
}

const detailsOpen = atom('shortcut.detailsOpen', false, { persist: 'plugin' })

function detailsSummary(story: StoryDetail): string {
  return clip([story.owners.length ? story.owners.join(', ') : 'No owner', story.epic?.name ?? 'No epic'].join(' · '), LABEL_MAX).text
}

function StoryView({ story }: { story: StoryDetail }) {
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Button size="sm" variant="ghost" disabled={read(busy) && hasUnsavedEdits()} onPress={closeStory}>
          ‹ Back
        </Button>
        {read(busy) ? (
          <Spinner label="Loading" labelHidden />
        ) : (
          <IconButton size="xs" variant="ghost" icon="refresh" label="Refresh story" tooltip="Reload from Shortcut" onPress={refreshStory} />
        )}
      </Row>
      <StoryHeader story={story} />
      <Messages area="top" />
      {read(previewing) === story.id ? (
        <Skeleton shape="text" lines={6} label={`Loading sc-${story.id}`} />
      ) : (
        <StoryBody story={story} />
      )}
    </Stack>
  )
}

function StoryBody({ story }: { story: StoryDetail }) {
  return (
    <Stack gap="md">
      <StoryWorkspaceSection story={story} />
      <Messages area="workspace" />
      {story.tasks.length > 0 ? <Separator /> : null}
      <StoryTasks story={story} />
      <Messages area="tasks" />
      {story.pullRequests.length + story.branches.length > 0 ? <Separator /> : null}
      <StoryCode story={story} />
      <Row gap="xs" align="center">
        <Box grow minWidth={0}>
          <Tabs label="Story content" value={read(storyTab)} onChange={(v) => set(storyTab, v)}>
            <Tab value="description" label="Description" icon="file-text" />
            <Tab
              value="comments"
              label={story.comments.length ? `Comments (${story.comments.length})` : 'Comments'}
              icon="edit"
            />
          </Tabs>
        </Box>
        {read(storyTab) === 'description' ? <DescriptionEditButton story={story} /> : null}
      </Row>
      <Box paddingY="xs">
        {read(storyTab) === 'comments' ? <StoryComments story={story} /> : <StoryDescription story={story} />}
      </Box>
      <Messages area="content" />
      <Separator />
      <Collapsible
        title="Details"
        description={read(detailsOpen) ? undefined : detailsSummary(story)}
        open={read(detailsOpen)}
        onChange={(open) => set(detailsOpen, open)}
      >
        <StoryMeta story={story} />
      </Collapsible>
      <Messages area="details" />
    </Stack>
  )
}

export default function Panel() {
  const status = read(connection)
  if (!status) return <Spinner label="Checking Shortcut connection" />
  if (!status.configured) return <ConnectForm />
  const story = read(detail)
  if (story) return <StoryView story={story} />
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>Shortcut</Heading>
        {status.user ? <Text muted size="xs">{`@${status.user.mentionName}`}</Text> : null}
      </Row>
      <Messages />
      <WorkspaceCard />
      <StoryList />
      <Separator />
      <Row justify="between" align="center">
        <Text muted size="xs">{status.user ? `Connected as ${status.user.name}` : 'Connected'}</Text>
        <Button size="xs" variant="ghost" tooltip="Forget the API token" onPress={disconnect}>
          Disconnect
        </Button>
      </Row>
    </Stack>
  )
}
