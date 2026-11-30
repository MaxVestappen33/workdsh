export function patchMnemonSkillMarket(source: string): string
export function ensureMnemonSkillMarket(profile: string): Promise<void>
export function verifyMnemonSkillMarket(profile: string): Promise<{
 package: string; version: string; file: string; sha256: string
}>
