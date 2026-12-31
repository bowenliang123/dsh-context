import {useCallback, useEffect, useState, useSyncExternalStore} from 'react'
import type {ContextSettings} from './settings'

export function useFleetRunningFilter(settings: ContextSettings): [boolean, (value: boolean) => void] {
  const configured = useSyncExternalStore(settings.store.subscribe.bind(settings.store), () => settings.fleetAgentFilter() === 'running')
  const [runningOnly, setRunningOnly] = useState(configured)
  const [pinned, setPinned] = useState(false)
  useEffect(() => {
    if (!pinned) setRunningOnly(configured)
  }, [configured, pinned])
  const change = useCallback((value: boolean): void => {
    setPinned(true)
    setRunningOnly(value)
  }, [])
  return [runningOnly, change]
}
