import { assert, test } from 'orca/testing'
import { copyToClipboard } from './clipboard'

test('copies through the first clipboard command that works', async () => {
  const { mkdtemp, writeFile, chmod, readFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'orca-shortcut-clip-'))
  const out = join(dir, 'copied')
  const copier = join(dir, 'copier')
  await writeFile(copier, `#!/bin/sh\ncat > '${out}'\n`)
  await chmod(copier, 0o755)
  await copyToClipboard('https://app.shortcut.com/acme/story/123', [
    { command: join(dir, 'missing'), args: [] },
    { command: '/usr/bin/false', args: [] },
    { command: copier, args: [] }
  ])
  assert.equal(await readFile(out, 'utf8'), 'https://app.shortcut.com/acme/story/123')
})

test('reports when no clipboard command exists', async () => {
  await assert.rejects(copyToClipboard('x', [{ command: '/nonexistent/pbcopy', args: [] }]), (e: { code?: string }) => e.code === 'clipboard_unavailable')
})
