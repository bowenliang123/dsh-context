export function filesOf(root: string, allowMissing?: boolean): Promise<string[]>

export function hashFile(path: string): Promise<string>

export function hashTree(root: string): Promise<{ sha256: string; lines: string[] }>
