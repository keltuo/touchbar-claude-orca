// The few Node APIs the worker uses. Orca's typings ship without @types/node, and a plugin has
// no node_modules, so these stand in for type-checking only (the worker runs on real Node).
declare const process: { readonly pid: number; readonly env: Record<string, string | undefined> }

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function readdirSync(path: string): string[]
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function writeFileSync(path: string, data: string): void
  export function renameSync(from: string, to: string): void
  export function unlinkSync(path: string): void
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void
  export function mkdtempSync(prefix: string): string
  export function watch(
    path: string,
    listener: () => void
  ): { close(): void; on(event: 'error', listener: (error: Error) => void): void }
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
}
