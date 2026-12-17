import { useCallback, useState } from 'react'

const TOKEN_TO_TIMING: Partial<Record<string, string>> = {
  thinking: 'reasoning',
  answers: 'text',
  toolCalls: 'tools',
}

const TIMING_TO_TOKEN: Partial<Record<string, string>> = {
  reasoning: 'thinking',
  text: 'answers',
  tools: 'toolCalls',
}

export function timingKeyOfToken(key: string | null): string | null {
  return key === null ? null : TOKEN_TO_TIMING[key] ?? null
}

export function tokenKeyOfTiming(key: string | null): string | null {
  return key === null ? null : TIMING_TO_TOKEN[key] ?? null
}

interface CardHover {
  side: 'tokens' | 'timing'
  key: string
}

export interface StatsCardLink {
  tokenLink: string | null
  timingLink: string | null
  onTokenHover: (key: string | null) => void
  onTimingHover: (key: string | null) => void
}

export function useStatsCardLink(): StatsCardLink {
  const [hover, setHover] = useState<CardHover | null>(null)
  const onTokenHover = useCallback((key: string | null): void => {
    setHover(prev => (key !== null ? { side: 'tokens', key } : prev?.side === 'tokens' ? null : prev))
  }, [])
  const onTimingHover = useCallback((key: string | null): void => {
    setHover(prev => (key !== null ? { side: 'timing', key } : prev?.side === 'timing' ? null : prev))
  }, [])
  return {
    tokenLink: hover?.side === 'timing' ? tokenKeyOfTiming(hover.key) : null,
    timingLink: hover?.side === 'tokens' ? timingKeyOfToken(hover.key) : null,
    onTokenHover,
    onTimingHover,
  }
}

export interface StatsCardHover {
  activeKey: string | null
  onHoverKey: (key: string | null) => void
  onPointerHover: (key: string | null) => void
}

export function useStatsCardHover(linkKey: string | null | undefined, onLink?: (key: string | null) => void): StatsCardHover {
  const [hoverKey, setHoverKey] = useState<string | null>(null)
  const onHoverKey = (key: string | null): void => {
    setHoverKey(key)
  }
  const onPointerHover = (key: string | null): void => {
    setHoverKey(key)
    onLink?.(key)
  }
  return { activeKey: linkKey ?? hoverKey ?? null, onHoverKey, onPointerHover }
}
