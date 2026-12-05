/** Download paths contain bearer credentials; never record them in request logs. */
export function redactMusicUrl(url: string): string {
  if (!url.startsWith('/api/music/')) return url;
  const path=url.split('?')[0]!;
  if (/^\/api\/music\/download\/[A-Za-z0-9_-]{32,128}\/status$/.test(path)) return '/api/music/download/:token/status';
  return path.replace(/^(\/api\/music\/download)(?:\/.*)?$/, '$1/:token');
}
