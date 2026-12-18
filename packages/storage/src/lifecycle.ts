import type { Db } from './database.js';
import { createCacheRepo } from './repos.js';

/** Keep the content cache shared until its last project is removed. */
export function ownedCache(db: Db): { get(key: string, jobId?: string): string | undefined; set(key: string, value: string, jobId?: string): void } {
  const repo = createCacheRepo(db);
  const claim = db.prepare('INSERT OR IGNORE INTO cache_owners(cache_key,project_id) SELECT ?,project_id FROM jobs WHERE id=?');
  return {
    get(key: string, jobId?: string) {
      const value = repo.get(key);
      if (value !== undefined && jobId) claim.run(key, jobId);
      return value;
    },
    set: db.transaction((key: string, value: string, jobId?: string) => {
      repo.set(key, value);
      if (jobId) claim.run(key, jobId);
    }),
  };
}

export function projectData(db: Db) {
  const erase = db.transaction((project: string, clearLegacy: boolean) => {
    for (const table of ['checkpoints', 'usage', 'usage_reservations']) {
      db.prepare('DELETE FROM ' + table + ' WHERE job_id IN (SELECT id FROM jobs WHERE project_id=?)').run(project);
    }
    db.prepare('DELETE FROM project_limits WHERE project_id=?').run(project);
    db.prepare('DELETE FROM jobs WHERE project_id=?').run(project);
    db.prepare('DELETE FROM projects WHERE path=?').run(project);
    db.prepare('DELETE FROM cache_owners WHERE project_id=?').run(project);
    if (clearLegacy) db.prepare("DELETE FROM cache_owners WHERE project_id=''").run();
    db.exec('DELETE FROM cache WHERE NOT EXISTS (SELECT 1 FROM cache_owners WHERE cache_key=cache.key)');
    db.prepare('INSERT OR IGNORE INTO removal_queue(project_id) VALUES(?)').run(project);
  });
  return {
    erase: (project: string, clearLegacy: boolean) => erase(project, clearLegacy),
    pending: () => db.prepare('SELECT project_id FROM removal_queue').pluck().all() as string[],
    finish: (project: string) => { db.prepare('DELETE FROM removal_queue WHERE project_id=?').run(project); },
  };
}
