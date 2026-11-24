import type { StoryDetail } from './shortcut'

export const PROMPT_MAX_CHARS = 4096

export function shortBranch(branch: string | null | undefined): string {
  return (branch ?? '').replace(/^refs\/heads\//, '')
}

const STORY_REF = /(?:^|[^a-z0-9])sc-(\d+)(?![a-z0-9])/gi
const LEGACY_BRANCH_REF = /(?:^|\/)ch(\d+)(?=\/|$)/i

export function storyIdFromBranch(branch: string | null | undefined): number | null {
  const name = shortBranch(branch)
  const legacy = LEGACY_BRANCH_REF.exec(name)
  return storyIdsFromText(name)[0] ?? (legacy ? Number(legacy[1]) : null)
}

export function storyIdsFromText(text: string | null | undefined): number[] {
  const ids: number[] = []
  for (const match of (text ?? '').matchAll(STORY_REF)) {
    const id = Number(match[1])
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

export function storyRefs(ids: number[]): string {
  return ids.map((id) => `sc-${id}`).join(', ')
}

export function slugify(input: string): string {
  return input
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
}

export function workspaceNameFor(story: Pick<StoryDetail, 'id' | 'name'>): string {
  return slugify(`sc-${story.id} ${story.name}`)
}

export function fillTemplate(template: string, story: Pick<StoryDetail, 'id' | 'url'>): string {
  const vars: Record<string, string> = { id: String(story.id), url: story.url }
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (Object.hasOwn(vars, key) ? vars[key] : match))
}

export function buildLaunchPrompt(story: Pick<StoryDetail, 'id' | 'url'>, template?: string | null): string {
  if (!template?.trim()) return `Work on Shortcut story sc-${story.id}. Read the story, its description and comments at ${story.url}`
  const custom = fillTemplate(template.trim(), story)
  if (custom.length <= PROMPT_MAX_CHARS && custom.includes(story.url)) return custom
  const pointer = `\n\nShortcut story sc-${story.id}: ${story.url}`
  return `${custom.slice(0, PROMPT_MAX_CHARS - pointer.length).trimEnd()}${pointer}`
}
