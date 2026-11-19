import type { StoryDetail, StoryEpic, StorySummary, WorkspaceMember } from './shortcut'

export type { StoryDetail, StoryEpic, StorySummary, WorkspaceMember }

export const OPEN_STORY_KEY = 'shortcut.openStoryId'
export const OPEN_REQUEST_KEY = 'shortcut.openRequest'
export const VIEWS_KEY = 'shortcut.views'

export type SavedView = {
  id: string
  name: string
  query: string
}

export function defaultViews(mentionName: string | null | undefined): SavedView[] {
  return [{ id: 'mine', name: 'My active stories', query: mentionName ? `owner:${mentionName} !is:done !is:archived` : '' }]
}

export function fillMentionName(query: string, mentionName: string): string {
  return query.split('{me}').join(mentionName)
}

export function splitViews(value: unknown): { views: SavedView[]; unreadable: unknown[] } {
  const views: SavedView[] = []
  const unreadable: unknown[] = []
  for (const v of Array.isArray(value) ? value : []) {
    const readable = typeof v?.id === 'string' && typeof v.name === 'string' && typeof v.query === 'string' && Boolean(v.query.trim())
    if (readable && !views.some((w) => w.id === v.id)) views.push({ ...v, query: v.query.trim() })
    else unreadable.push(v)
  }
  return { views, unreadable }
}

export function parseViews(value: unknown): SavedView[] | null {
  const { views } = splitViews(value)
  return views.length > 0 ? views : null
}

const CODE_TAG = /^\[shortcut:([a-z_]+)\] /

export function tagErrorCode(code: string, message: string): string {
  return `[shortcut:${code}] ${message}`
}

export function readErrorCode(error: unknown): { code: string | null; message: string } {
  const raw = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error)
  const tagged = CODE_TAG.exec(raw)
  if (tagged) return { code: tagged[1], message: raw.slice(tagged[0].length) }
  const code = (error as { code?: unknown })?.code
  return { code: typeof code === 'string' ? code : null, message: raw }
}

export interface ConnectionStatus {
  configured: boolean
  user: WorkspaceMember | null
  errorCode?: string
  errorDetail?: string
}

export interface WorkspaceStory {
  storyId: number
  source: 'link' | 'branch' | 'pr'
  pullRequest?: number
  otherStoryIds?: number[]
}

export interface OrcaProject {
  id: string
  name: string
}

export interface LinkedWorkspace {
  id: string
  displayName: string
  branch: string
  source: 'link' | 'branch' | 'pr'
  pullRequest?: number
  agent?: 'working' | 'permission' | 'done'
}

export interface StoryCodeRefs {
  pullRequests: { url: string; number: number; branch: string; target?: string }[]
  branches: { name: string; url: string }[]
}

export interface StartedWorkspace {
  storyId: number
  name: string
  displayName: string | null
  branch: string | null
  warning: string | null
  movedTo?: string | null
}

export interface FailedWorkspace {
  storyId: number
  name: string
  errorCode: string
  errorDetail: string
}

declare module 'orca' {
  interface PluginRequests {
    'shortcut.status': { output: ConnectionStatus }
    'shortcut.connect': { input: { token: string }; output: ConnectionStatus }
    'shortcut.disconnect': { output: ConnectionStatus }
    'shortcut.stories': {
      input: { query: string; next?: string; size?: number }
      output: { stories: StorySummary[]; total: number; next?: string | null }
    }
    'shortcut.story': { input: { id: number; fresh?: boolean }; output: StoryDetail }
    'shortcut.setState': { input: { id: number; stateId: number }; output: { story: StoryDetail | null } }
    'shortcut.assignToMe': { input: { id: number }; output: { story: StoryDetail | null } }
    'shortcut.comment': { input: { id: number; text: string }; output: { story: StoryDetail | null } }
    'shortcut.editComment': { input: { id: number; commentId: number; from: string; to: string }; output: { story: StoryDetail | null } }
    'shortcut.deleteComment': { input: { id: number; commentId: number }; output: { story: StoryDetail | null } }
    'shortcut.setTask': { input: { id: number; taskId: number; complete: boolean }; output: { story: StoryDetail | null } }
    'shortcut.members': { output: { members: WorkspaceMember[] } }
    'shortcut.epics': { output: { epics: StoryEpic[] } }
    'shortcut.editStory': {
      input: StoryEdit
      output: { story: StoryDetail | null }
    }
    'shortcut.workspaceStory': { input: { branch: string; displayName?: string }; output: { story: WorkspaceStory | null } }
    'shortcut.link': { input: { branch: string; displayName?: string; storyId: number }; output: { story: WorkspaceStory | null } }
    'shortcut.unlink': { input: { branch: string; displayName?: string }; output: { story: WorkspaceStory | null } }
    'shortcut.ignoreMatch': { input: { branch: string; displayName?: string; storyId: number }; output: { story: WorkspaceStory | null } }
    'shortcut.orcaProjects': {
      input: { branch?: string; displayName?: string }
      output: { projects: OrcaProject[]; currentProjectId: string | null }
    }
    'shortcut.storyWorkspaces': {
      input: { storyId: number; code?: StoryCodeRefs }
      output: { workspaces: LinkedWorkspace[]; errorCode?: string; errorDetail?: string }
    }
    'shortcut.agentStatus': {
      input: { ids: string[] }
      output: { agents: Record<string, LinkedWorkspace['agent'] | null> }
    }
    'shortcut.openWorkspace': { input: { workspaceId: string }; output: { opened: true } }
    'shortcut.openInOrca': { input: { url: string }; output: { opened: true } }
    'shortcut.copy': { input: { text: string }; output: { copied: true } }
    'shortcut.startWorkspace': {
      input: { storyId: number; orcaProjectId: string; agent: string | null; activate: boolean }
      output: { accepted: true; name: string }
    }
    'shortcut.startsInProgress': { output: { storyIds: number[] } }
  }
  interface PluginPanelEvents {
    'shortcut.storyChanged': { id: number; cached?: boolean }
    'shortcut.linksChanged': { branch: string }
    'shortcut.workspaceStarted': StartedWorkspace
    'shortcut.workspaceFailed': FailedWorkspace
  }
}

export interface StoryEdit {
  id: number
  description?: { from: string; to: string }
  addOwner?: string
  removeOwner?: string
  requesterId?: string
  epicId?: number | null
}
