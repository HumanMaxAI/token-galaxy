// Minimal ambient declarations for the Node.js builtins used by the worker and
// its tests. Type-only: the plugin ships no Node typings package.

declare const process: {
  platform: string
  getuid?: () => number
  env: Record<string, string | undefined>
  argv: string[]
  execPath: string
  cwd(): string
  exitCode?: number
  memoryUsage(): { heapUsed: number; arrayBuffers: number; rss: number }
}

declare const Buffer: {
  from(input: string | Uint8Array | number[], encoding?: string): Uint8Array & {
    toString(encoding?: string): string
  }
  alloc(size: number): Uint8Array
  concat(parts: Uint8Array[]): Uint8Array
  byteLength(input: string): number
  isBuffer(value: unknown): boolean
}

declare module 'node:fs' {
  export function readFileSync(path: string | URL, encoding: 'utf8'): string
  export function readFileSync(path: string | URL): Uint8Array
  export function writeFileSync(path: string, data: string | Uint8Array, options?: unknown): void
  export function mkdirSync(path: string, options?: unknown): void
  export function rmSync(path: string, options?: unknown): void
  export function mkdtempSync(prefix: string): string
  export function existsSync(path: string): boolean
  export function realpathSync(path: string): string
  export function lstatSync(path: string, options?: { bigint?: boolean }): any
  export function statSync(path: string, options?: { bigint?: boolean }): any
  export function chmodSync(path: string, mode: number): void
  export function symlinkSync(target: string, path: string, type?: string): void
  export function readdirSync(path: string, options?: unknown): string[]
  export function openSync(path: string, flags: string | number): number
  export function writeSync(fd: number, data: Uint8Array | string): number
  export function closeSync(fd: number): void
  export function utimesSync(path: string, atime: number, mtime: number): void
  export const constants: {
    O_RDONLY: number
    O_NOFOLLOW: number
    O_NONBLOCK: number
  }
}

declare module 'node:fs/promises' {
  export function lstat(path: string, options: { bigint: true }): Promise<unknown>
  export function open(path: string, flags: number): Promise<unknown>
  export function opendir(path: string): Promise<unknown>
  export function realpath(path: string): Promise<string>
  export function readFile(path: string): Promise<Uint8Array>
  export function writeFile(path: string, data: string | Uint8Array): Promise<void>
  export function mkdir(path: string, options?: unknown): Promise<unknown>
  export function rm(path: string, options?: unknown): Promise<void>
  export function readdir(path: string, options?: unknown): Promise<string[]>
  export function lstat(path: string): Promise<any>
  export function chmod(path: string, mode: number): Promise<void>
  export function symlink(target: string, path: string, type?: string): Promise<void>
  export function utimes(path: string, atime: number, mtime: number): Promise<void>
}

declare module 'node:path' {
  export function join(...parts: string[]): string
  export function relative(from: string, to: string): string
  export function isAbsolute(input: string): boolean
  export function dirname(input: string): string
  export function resolve(...parts: string[]): string
  export function basename(input: string): string
  export function normalize(input: string): string
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare module 'node:zlib' {
  export const constants: {
    ZSTD_d_windowLogMax: number
    ZSTD_c_compressionLevel?: number
  }
  export function createZstdDecompress(options?: unknown): unknown
  export function createZstdCompress(options?: unknown): unknown
  export function zstdCompressSync(input: Uint8Array, options?: unknown): Uint8Array
  export function zstdDecompressSync(input: Uint8Array, options?: unknown): Uint8Array
}

declare module 'node:string_decoder' {
  export class StringDecoder {
    constructor(encoding?: string)
    write(chunk: Uint8Array): string
    end(): string
  }
}

declare module 'node:module' {
  export function createRequire(
    url: string | URL
  ): { (id: string): any; resolve(id: string): string }
}

declare module 'node:child_process' {
  export function spawnSync(
    command: string,
    args?: string[],
    options?: unknown
  ): { status: number | null; stdout: any; stderr: any; error?: unknown }
  export function execFileSync(
    command: string,
    args?: string[],
    options?: unknown
  ): unknown
}

declare module 'node:net' {
  export function createServer(listener?: unknown): any
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}
