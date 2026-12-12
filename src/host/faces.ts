export interface ListRecordLike {
  header?: unknown
}

export interface SessionQueryFace {
  listSessions(signal?: AbortSignal): Promise<unknown>
}

export interface ProjectedBlock {
  values?: unknown
  asOfSeq?: unknown
}

export interface SnapshotProjectionsFace {
  snapshot(session: unknown, keys?: ReadonlySet<string> | readonly string[]): ProjectedBlock | undefined
}

export interface StateProjectionsFace {
  stateOf?(session: unknown, key: string): unknown
  snapshot?(session: unknown, keys?: ReadonlySet<string> | readonly string[]): unknown
}

export interface CachedSnapshotFace {
  cachedSnapshot(header: unknown, keys?: ReadonlySet<string> | readonly string[]): ProjectedBlock | undefined
}

export interface CacheProjectionsFace {
  getProjectionsFromCache(
    header: unknown,
    keys?: ReadonlySet<string> | readonly string[],
    options?: { acceptLowerFormatVersion?: boolean },
  ): ProjectedBlock | undefined
}

export function cachedFaceOf(cache: unknown, registry: unknown): CachedSnapshotFace | undefined {
  if (cache !== null && typeof cache === 'object' && typeof (cache as CachedSnapshotFace).cachedSnapshot === 'function') {
    return cache as CachedSnapshotFace
  }
  const projections = registry as CacheProjectionsFace | null | undefined
  if (projections === null || typeof projections !== 'object' || typeof projections.getProjectionsFromCache !== 'function') {
    return undefined
  }
  return {
    cachedSnapshot: (header, keys) => projections.getProjectionsFromCache(header, keys, { acceptLowerFormatVersion: true }),
  }
}

export interface SessionsFace {
  get?(id: string): unknown
}
