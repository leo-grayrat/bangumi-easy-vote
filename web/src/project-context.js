const RECENT_PROJECT_KEY = 'bangumi-easy-vote:recent-project';

export function recentProjectId() {
  try {
    return localStorage.getItem(RECENT_PROJECT_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

export function rememberProjectId(id) {
  try {
    localStorage.setItem(RECENT_PROJECT_KEY, id);
  } catch {
    // IndexedDB remains available when localStorage is blocked.
  }
}

export function updateProjectLinks(projectId) {
  document.querySelectorAll('[data-project-link]').forEach((link) => {
    const target = new URL(link.dataset.projectLink, window.location.href);
    if (projectId) target.searchParams.set('project', projectId);
    link.href = target.href;
  });
}

export function ensureProjectInUrl(id) {
  const url = new URL(window.location.href);
  if (url.searchParams.get('project') !== id) {
    url.searchParams.set('project', id);
    window.history.replaceState(null, '', url);
  }
  updateProjectLinks(id);
}
