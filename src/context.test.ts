import { assert, test } from 'orca/testing'
import { buildLaunchPrompt, PROMPT_MAX_CHARS, storyIdFromBranch, storyIdsFromText, workspaceNameFor } from './context'
import { STORY } from './fixtures'

test('finds the story id in branch names the way Shortcut does', () => {
  assert.equal(storyIdFromBranch('refs/heads/ada/sc-123-fix-token'), 123)
  assert.equal(storyIdFromBranch('feature/sc-42'), 42)
  assert.equal(storyIdFromBranch('chore/sc-90017/write-the-spec'), 90017)
  assert.equal(storyIdFromBranch('SC-7_thing'), 7)
  assert.equal(storyIdFromBranch('disc-123'), null)
  assert.equal(storyIdFromBranch('feature/ch4521/legacy'), 4521)
  assert.equal(storyIdFromBranch('fetch123'), null)
  assert.equal(storyIdFromBranch('main'), null)
})

test('ignores ids glued to the letters around them', () => {
  assert.equal(storyIdFromBranch('ch4nge-log'), null)
  assert.equal(storyIdFromBranch('arm-ch64v2'), null)
  assert.equal(storyIdFromBranch('docs/ch2-intro'), null)
  assert.equal(storyIdFromBranch('user/ch2'), 2)
  assert.equal(storyIdFromBranch('bump-ch5'), null)
  assert.equal(storyIdFromBranch('fix_ch12/x'), null)
  assert.deepEqual(storyIdsFromText('Support CH340 adapter (ch12)'), [])
  assert.equal(storyIdFromBranch('fix/ch3cksum-sc-12345'), 12345)
  assert.deepEqual(storyIdsFromText('Fix ch2a parsing (sc-9)'), [9])
  assert.deepEqual(storyIdsFromText('sc-1, sc-2_x and [sc-3]'), [1, 2, 3])
})

test('names the workspace sc-<id>-<slug>, at most 48 characters', () => {
  assert.equal(workspaceNameFor({ id: 123, name: 'Fix token refresh!' }), 'sc-123-fix-token-refresh')
  assert.equal(workspaceNameFor({ id: 9, name: 'Añadir caché' }), 'sc-9-anadir-cache')
  const long = workspaceNameFor({ id: 1, name: 'x'.repeat(60) + ' y' })
  assert.ok(long.length <= 48 && long.startsWith('sc-1-') && !long.endsWith('-'))
})

test('fills only id and url in the instruction template', () => {
  assert.equal(buildLaunchPrompt(STORY, 'Fix sc-{id} at {url} {name}'), 'Fix sc-123 at https://app.shortcut.com/acme/story/123 {name}')
})

test('the launch prompt gives the story URL and no story text', () => {
  const prompt = buildLaunchPrompt(STORY)
  assert.equal(prompt, 'Work on Shortcut story sc-123. Read the story, its description and comments at https://app.shortcut.com/acme/story/123')
  assert.equal(buildLaunchPrompt(STORY, 'Fix it.'), 'Fix it.\n\nShortcut story sc-123: https://app.shortcut.com/acme/story/123')
  assert.equal(buildLaunchPrompt(STORY, 'Fix {url}'), 'Fix https://app.shortcut.com/acme/story/123')
  const longUrl = { ...STORY, url: `https://app.shortcut.com/acme/story/123/${'a-very-long-title-slug-'.repeat(6)}` }
  for (const template of ['y'.repeat(4000), `${'y'.repeat(3990)} {url}`]) {
    const prompt = buildLaunchPrompt(longUrl, template)
    assert.ok(prompt.length <= PROMPT_MAX_CHARS)
    assert.ok(prompt.endsWith(`Shortcut story sc-123: ${longUrl.url}`))
    assert.equal(prompt.split(longUrl.url).length, 2)
  }
})

test('only the documented placeholders are filled in the launch instructions', () => {
  assert.equal(buildLaunchPrompt({ id: 7, url: 'https://x/7' }, 'Do {id} {constructor} {toString} at {url}'), 'Do 7 {constructor} {toString} at https://x/7')
})
