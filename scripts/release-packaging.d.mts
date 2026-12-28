export function sha256File(file: string): string;
export function normalizeEntryName(name: string): string;
export function listZipEntries(file: string): string[];
export function listTarGzEntries(file: string): string[];
export function assertArchiveRoot(file: string, required?: string[]): string[];
export function parseSums(text: string): Map<string, string>;
export function verifySums(dir: string): Map<string, string>;
export function finalizeRelease(
  dir: string,
  opts: {
    provenanceName?: string;
    provenance: Record<string, unknown>;
    artifactNames: string[];
  },
): { provenancePath: string; sumsPath: string; record: Record<string, any> };
export function psQuote(path: string): string;
