export type WatchLogLevel = 'log' | 'warn' | 'error'
export type WatchStyle = 'bold' | 'dim' | 'red' | 'green' | 'yellow' | 'cyan'
export interface WatchStream {
  readonly isTTY?: boolean
}
export function paint(text: string, style: WatchStyle, stream?: WatchStream): string
export function formatBytes(bytes: number): string
export function watchLog(level: WatchLogLevel, message: string): void
