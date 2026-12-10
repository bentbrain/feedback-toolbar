import type { Theme, User } from '../shared/models.js';

interface BootProjectMeta {
  id: string;
  name: string;
  theme: Theme;
}

export interface BootConfig {
  stylesHref: string;
  appHref: string;
  project?: BootProjectMeta;
}

export interface InitialSession {
  status: 'available' | 'unavailable' | 'blocked';
  user: User | null;
}

export interface ToolbarBootContext {
  project?: BootProjectMeta;
  initialSession: InitialSession | null;
  initialConnecting: boolean;
  subscribeMessages: (handler: (event: MessageEvent<unknown>) => void) => () => void;
}

export interface GatekeeperDeps {
  connectRequested: boolean;
  hasConnection: () => boolean;
  probeSession: () => Promise<InitialSession>;
  mountUi: (context: ToolbarBootContext) => Promise<void>;
  project?: BootProjectMeta;
  isVisible: () => boolean;
  backoffMs?: readonly number[];
  focusCooldownMs?: number;
  now?: () => number;
  scheduleTimer?: (callback: () => void, ms: number) => () => void;
}

const DEFAULT_STYLES_HREF = '/styles.css';
const DEFAULT_APP_HREF = '/dashboard-assets/toolbar-ui.js';
const DEFAULT_BACKOFF_MS: readonly number[] = [5_000, 15_000, 60_000];
const MAX_QUEUED_MESSAGES = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSafeAssetHref(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    /^\/[A-Za-z0-9_./-]+$/.test(value)
  );
}

function parseTheme(value: unknown): Theme | null {
  if (!isRecord(value)) return null;
  const mode = value.mode;
  const accent = value.accent;
  const radius = value.radius;
  const density = value.density;
  const placement = value.placement;
  if (
    (mode !== 'light' && mode !== 'dark' && mode !== 'system') ||
    typeof accent !== 'string' ||
    !/^#[\da-fA-F]{6}$/.test(accent) ||
    (radius !== 'square' && radius !== 'soft' && radius !== 'round') ||
    (density !== 'comfortable' && density !== 'compact') ||
    (placement !== 'bottom-right' && placement !== 'bottom-left')
  )
    return null;
  return { mode, accent, radius, density, placement };
}

function parseProjectMeta(value: unknown): BootProjectMeta | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return undefined;
  const theme = parseTheme(value.theme);
  if (!theme) return undefined;
  return { id: value.id, name: value.name, theme };
}

export function parseBootConfig(raw: string | null | undefined): BootConfig {
  if (!raw) return { stylesHref: DEFAULT_STYLES_HREF, appHref: DEFAULT_APP_HREF };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { stylesHref: DEFAULT_STYLES_HREF, appHref: DEFAULT_APP_HREF };
    const stylesHref = isSafeAssetHref(parsed.stylesHref) ? parsed.stylesHref : DEFAULT_STYLES_HREF;
    const appHref = isSafeAssetHref(parsed.appHref) ? parsed.appHref : DEFAULT_APP_HREF;
    const project = parseProjectMeta(parsed.project);
    return project ? { stylesHref, appHref, project } : { stylesHref, appHref };
  } catch {
    return { stylesHref: DEFAULT_STYLES_HREF, appHref: DEFAULT_APP_HREF };
  }
}

export function hasStoredConnection(
  projectId: string,
  parentOrigin: string,
  session: Pick<Storage, 'getItem'> | null,
  local: Pick<Storage, 'getItem'> | null,
  now = Date.now(),
): boolean {
  if (!projectId || !parentOrigin || !session || !local) return false;
  try {
    const id = session.getItem(`feedback-embed:${projectId}:${parentOrigin}`);
    if (!id || !/^[a-f0-9-]{36}$/.test(id)) return false;
    const raw = local.getItem(`feedback-connection:${id}`);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    return (
      isRecord(parsed) &&
      typeof parsed.expires === 'number' &&
      parsed.expires > now &&
      isRecord(parsed.connection)
    );
  } catch {
    return false;
  }
}

export function parseSessionPayload(value: unknown): User | null {
  if (!isRecord(value) || value.kind !== 'embed' || !isRecord(value.user)) return null;
  const user = value.user;
  if (
    typeof user.id !== 'string' ||
    typeof user.name !== 'string' ||
    typeof user.email !== 'string' ||
    typeof user.createdAt !== 'string'
  )
    return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
  };
}

export function createGatekeeper(deps: GatekeeperDeps) {
  const backoff = deps.backoffMs ?? DEFAULT_BACKOFF_MS;
  const focusCooldownMs = deps.focusCooldownMs ?? 1_000;
  const now = deps.now ?? (() => Date.now());
  const scheduleTimer =
    deps.scheduleTimer ??
    ((callback: () => void, ms: number) => {
      const handle = setTimeout(callback, ms);
      return () => {
        clearTimeout(handle);
      };
    });

  let mounted = false;
  let booting: Promise<void> | null = null;
  let probing = false;
  let connectTriggered = deps.connectRequested;
  let initialSession: InitialSession | null = null;
  let retryIndex = 0;
  let cancelPendingRetry: (() => void) | null = null;
  let lastProbeAt = Number.NEGATIVE_INFINITY;
  const queue: MessageEvent<unknown>[] = [];
  let receiver: ((event: MessageEvent<unknown>) => void) | null = null;

  const cancelRetry = () => {
    if (cancelPendingRetry !== null) {
      cancelPendingRetry();
      cancelPendingRetry = null;
    }
  };

  const subscribeMessages = (handler: (event: MessageEvent<unknown>) => void) => {
    receiver = handler;
    for (const queued of queue.splice(0)) handler(queued);
    return () => {
      if (receiver === handler) receiver = null;
    };
  };

  const shouldBootDirectly = () =>
    connectTriggered || deps.hasConnection() || initialSession?.status === 'available';

  const scheduleRetry = () => {
    if (mounted || booting || cancelPendingRetry !== null) return;
    const delay = backoff[retryIndex];
    if (delay === undefined) return;
    cancelPendingRetry = scheduleTimer(() => {
      cancelPendingRetry = null;
      if (!deps.isVisible()) return;
      retryIndex++;
      if (shouldBootDirectly()) {
        void triggerBoot();
      } else {
        void checkSession(false);
      }
    }, delay);
  };

  const triggerBoot = (): Promise<void> => {
    if (mounted) return Promise.resolve();
    if (booting) return booting;
    cancelRetry();
    const context: ToolbarBootContext = {
      ...(deps.project ? { project: deps.project } : {}),
      initialSession,
      initialConnecting: connectTriggered,
      subscribeMessages,
    };
    booting = deps
      .mountUi(context)
      .then(() => {
        mounted = true;
      })
      .catch(() => {
        booting = null;
        if (deps.isVisible()) scheduleRetry();
      });
    return booting;
  };

  const checkSession = async (fromEvent: boolean): Promise<void> => {
    if (mounted || booting || probing) return;
    const timestamp = now();
    if (fromEvent && timestamp - lastProbeAt < focusCooldownMs) return;
    probing = true;
    lastProbeAt = timestamp;
    try {
      const session = await deps.probeSession();
      initialSession = session;
      if (session.status === 'available') {
        await triggerBoot();
      } else if (deps.isVisible()) {
        scheduleRetry();
      }
    } catch {
      initialSession = { status: 'blocked', user: null };
      if (deps.isVisible()) scheduleRetry();
    } finally {
      probing = false;
    }
  };

  const handleMessage = (event: MessageEvent<unknown>) => {
    if (receiver) {
      receiver(event);
      return;
    }
    if (queue.length >= MAX_QUEUED_MESSAGES) queue.shift();
    queue.push(event);
    if (isRecord(event.data) && event.data.type === 'feedback:connect') {
      connectTriggered = true;
      void triggerBoot();
    }
  };

  const start = () => {
    if (deps.connectRequested || deps.hasConnection()) {
      void triggerBoot();
      return;
    }
    void checkSession(false);
  };

  const onFocusOrVisible = () => {
    if (mounted || booting || !deps.isVisible()) return;
    if (shouldBootDirectly()) {
      void triggerBoot();
      return;
    }
    void checkSession(true);
  };

  const destroy = () => {
    cancelRetry();
  };

  return {
    start,
    handleMessage,
    onFocusOrVisible,
    destroy,
    isMounted: () => mounted,
  };
}

function ensureStylesheet(href: string): Promise<boolean> {
  const existing = document.head.querySelector('link[rel="stylesheet"][data-feedback-styles="1"]');
  if (existing instanceof HTMLLinkElement && existing.getAttribute('href') === href)
    return Promise.resolve(true);
  return new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.feedbackStyles = '1';
    link.addEventListener(
      'load',
      () => {
        resolve(true);
      },
      { once: true },
    );
    link.addEventListener(
      'error',
      () => {
        link.remove();
        resolve(false);
      },
      { once: true },
    );
    document.head.append(link);
  });
}

async function loadToolbarModule(
  href: string,
  attempt: number,
): Promise<(context: ToolbarBootContext) => void> {
  const specifier = attempt > 0 ? `${href}?retry=${attempt}` : href;
  const loaded: unknown = await import(specifier);
  if (isRecord(loaded) && 'mountToolbar' in loaded) {
    const mount: unknown = loaded.mountToolbar;
    if (typeof mount === 'function') {
      return (context: ToolbarBootContext) => {
        Reflect.apply(mount, loaded, [context]);
      };
    }
  }
  throw new Error('Toolbar UI module is missing mountToolbar.');
}

async function fetchSession(projectId: string, parentOrigin: string): Promise<InitialSession> {
  try {
    const response = await fetch('/api/me', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'x-feedback-project': projectId,
        'x-feedback-origin': parentOrigin,
      },
      credentials: 'same-origin',
      redirect: 'error',
    });
    if (response.ok) {
      const user = parseSessionPayload(await response.json());
      if (user) return { status: 'available', user };
      return { status: 'blocked', user: null };
    }
    return { status: response.status === 401 ? 'unavailable' : 'blocked', user: null };
  } catch {
    return { status: 'blocked', user: null };
  }
}

function bootstrapToolbar() {
  const parameters = new URLSearchParams(location.search);
  const projectId = parameters.get('project') ?? '';
  const parentOrigin = parameters.get('origin') ?? '';
  const connectRequested = parameters.get('connect') === '1';
  const bootElement = document.getElementById('feedback-boot');
  const config = parseBootConfig(bootElement?.textContent);
  const storage = (kind: 'sessionStorage' | 'localStorage'): Storage | null => {
    try {
      return window[kind];
    } catch {
      return null;
    }
  };
  let bootAttempt = 0;
  const gatekeeper = createGatekeeper({
    connectRequested,
    ...(config.project ? { project: config.project } : {}),
    hasConnection: () =>
      hasStoredConnection(
        projectId,
        parentOrigin,
        storage('sessionStorage'),
        storage('localStorage'),
      ),
    probeSession: () => fetchSession(projectId, parentOrigin),
    mountUi: async (context) => {
      const attempt = bootAttempt++;
      const [moduleResult, primaryStylesOk] = await Promise.allSettled([
        loadToolbarModule(config.appHref, attempt),
        ensureStylesheet(config.stylesHref),
      ]);
      const stylesOk = primaryStylesOk.status === 'fulfilled' && primaryStylesOk.value;
      if (moduleResult.status === 'fulfilled') {
        if (!stylesOk && config.stylesHref !== DEFAULT_STYLES_HREF) {
          await ensureStylesheet(DEFAULT_STYLES_HREF);
        }
        moduleResult.value(context);
        return;
      }
      // If a long-lived guest tab spans two+ releases, its SHA-qualified asset URLs may be pruned.
      // Fall back to the current release's unversioned static asset paths before surfacing failure.
      if (config.appHref !== DEFAULT_APP_HREF) {
        const [fallbackMount] = await Promise.all([
          loadToolbarModule(DEFAULT_APP_HREF, attempt),
          stylesOk ? Promise.resolve(true) : ensureStylesheet(DEFAULT_STYLES_HREF),
        ]);
        fallbackMount(context);
        return;
      }
      throw moduleResult.reason;
    },
    isVisible: () => document.visibilityState === 'visible',
  });
  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.origin !== parentOrigin || event.source !== parent) return;
    gatekeeper.handleMessage(event);
  });
  window.addEventListener('focus', () => {
    gatekeeper.onFocusOrVisible();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') gatekeeper.onFocusOrVisible();
  });
  try {
    const channel = new BroadcastChannel('feedback-session');
    channel.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (gatekeeper.isMounted()) {
        channel.close();
        return;
      }
      if (isRecord(event.data) && event.data.type === 'sign-in') gatekeeper.onFocusOrVisible();
    });
  } catch {
    /* BroadcastChannel may be unavailable in restricted contexts. */
  }
  gatekeeper.start();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  bootstrapToolbar();
}
