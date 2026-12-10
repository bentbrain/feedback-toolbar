import type { Project } from './models.js';

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ??
      character,
  );
}

export function installation(project: Project, server: string) {
  const snippet = `<script defer src="${escapeHtml(server)}/embed.js" data-project="${escapeHtml(project.id)}"></script>`;
  return {
    projectId: project.id,
    server,
    snippet,
    module: `import { mountFeedback } from 'feedback-toolbar';\nconst toolbar = mountFeedback({ server: '${server}', projectId: '${project.id}' });`,
    config: { server, projectId: project.id },
    csp: { scriptSrc: server, frameSrc: server, connectSrc: server },
    instructions:
      'Add the script once to the shared HTML layout. For a JavaScript app, use mountFeedback after the page mounts and call destroy on cleanup. Public configuration contains no credentials.',
  };
}
