import { setupContextMemory, type SetupOptions } from './setup.js';

export function doctorContextMemory(options: SetupOptions): { ok: boolean; issues: string[] } {
  try {
    const issues = setupContextMemory({ ...options, dryRun: true });
    return { ok: issues.length === 0, issues };
  } catch (error) {
    return { ok: false, issues: [error instanceof Error ? error.message : 'Invalid installation'] };
  }
}
