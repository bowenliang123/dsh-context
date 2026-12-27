const STYLES = {bold: '1', dim: '2', red: '31', green: '32', yellow: '33', cyan: '36'}
const pad = value => String(value).padStart(2, '0')

const colorEnabled = stream =>
  process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== '0' && (process.env.FORCE_COLOR !== undefined || (stream.isTTY === true && process.env.TERM !== 'dumb'))

export function paint(text, style, stream = process.stdout) {
  return colorEnabled(stream) ? `\x1b[${STYLES[style]}m${text}\x1b[0m` : text
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export function watchLog(level, message) {
  const now = new Date()
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  const stream = level === 'log' ? process.stdout : process.stderr
  const tone = level === 'error' ? 'red' : level === 'warn' ? 'yellow' : 'cyan'
  const body = level === 'log' ? message : paint(message, tone, stream)
  console[level](`${paint('[watch]', tone, stream)} ${paint(time, 'dim', stream)} ${body}`)
}
