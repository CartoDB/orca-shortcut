import { ShortcutError } from './shortcut'

type Copier = { command: string; args: string[] }

export function clipboardCommands(platform: NodeJS.Platform): Copier[] {
  if (platform === 'darwin') return [{ command: 'pbcopy', args: [] }]
  if (platform === 'win32') return [{ command: 'clip', args: [] }]
  return [
    { command: 'wl-copy', args: [] },
    { command: 'xclip', args: ['-selection', 'clipboard'] },
    { command: 'xsel', args: ['--clipboard', '--input'] }
  ]
}

function pipeTo(copier: Copier, text: string): Promise<void> {
  return import('node:child_process').then(
    ({ spawn }) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn(copier.command, copier.args, { stdio: ['pipe', 'ignore', 'ignore'], timeout: 5_000 })
        child.on('error', reject)
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${copier.command} exited with code ${code}`))))
        child.stdin.end(text)
      })
  )
}

export async function copyToClipboard(text: string, copiers = clipboardCommands(process.platform)): Promise<void> {
  let last: unknown
  for (const copier of copiers) {
    try {
      await pipeTo(copier, text)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT' || !last) last = error
    }
  }
  const missing = (last as NodeJS.ErrnoException)?.code === 'ENOENT'
  throw new ShortcutError(
    'clipboard_unavailable',
    missing ? `No clipboard command found (tried ${copiers.map((c) => c.command).join(', ')}).` : String((last as Error)?.message ?? last)
  )
}
