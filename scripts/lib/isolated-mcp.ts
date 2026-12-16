export function isolatedMcpEnvironment(home: string) {
  return { ...process.env, HOME: home, USERPROFILE: home, CONTEXT_ENGINE_SYNC_MODE: 'none' };
}
