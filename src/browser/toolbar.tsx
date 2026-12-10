import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import { CSPProvider } from '@base-ui/react/csp-provider';
import {
  ArrowLeft,
  ArrowUpRight,
  MessageCircle,
  Plus,
  Target,
  X,
  Loader2,
  MapPin,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Context, Theme, Thread, User } from '../shared/models.js';
import {
  contextSchema,
  defaultTheme,
  jobEnvelopeSchema,
  projectSchema,
  publicUserSchema,
  themeOverridesSchema,
  themeSchema,
  threadDetailSchema,
  threadEnvelopeSchema,
  threadPageSchema,
  threadSchema,
} from './lib/schemas.js';
import type { ThemeOverrides } from './lib/schemas.js';
import {
  array,
  boolean,
  literal,
  nullable,
  number,
  oneOf,
  parser,
  record,
  string,
} from './lib/validate.js';
import { createConnectionStore } from './connection-store.js';
import { newestJob, newestThread, requestWork, useMutationState } from './mutations.js';
import { ApiError, applyTheme, messageOf, relativeTime, request, rootElement } from './ui.js';
import { Button } from './components/ui/button.js';
import { Badge } from './components/ui/badge.js';
import { Textarea } from './components/ui/textarea.js';
import { Label } from './components/ui/label.js';
import { TooltipProvider } from './components/ui/tooltip.js';
import { Toaster } from './components/ui/sonner.js';
import { Conversation } from './components/conversation.js';
import { Empty } from './components/empty.js';
import { IconAction } from './components/icon-action.js';
import { JobBadge, UnsubmittedFeedback } from './components/work-badges.js';
import type { Work } from './components/work-badges.js';
import { ConnectionError, deviceConnectionSchema, exchangeConnection } from './oauth.js';
import { boundedMessage, maxPins } from './pin-protocol.js';
import type { ToolbarBootContext } from './toolbar-boot.js';

const parameters = new URLSearchParams(location.search);
const projectId = parameters.get('project') ?? '';
const parentOrigin = parameters.get('origin') ?? '';
const connectRequested = parameters.get('connect') === '1';
const embedHeaders = { 'x-feedback-project': projectId, 'x-feedback-origin': parentOrigin };
const send = (data: unknown) => {
  parent.postMessage(data, parentOrigin);
};
function applyToolbarTheme(theme: Theme) {
  applyTheme(theme);
  const rendered = {
    ...theme,
    mode: document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light',
    accent: document.documentElement.style.getPropertyValue('--primary').trim(),
  };
  send({ type: 'feedback:theme', theme: rendered, ...rendered });
}
const publicProjectSchema = parser((input) => {
  const data = record(input);
  return { name: string(data.name), theme: themeSchema.parse(data.theme) };
});
const threadBatchSchema = parser((input) => ({
  threads: array(record(input).threads, threadSchema.parse),
}));
const olderThreadsSchema = parser((input) => {
  const data = record(input);
  return {
    threads: array(data.threads, threadSchema.parse),
    nextBefore: nullable(data.nextBefore, number),
  };
});
const projectsResponseSchema = parser((input) => ({
  projects: array(record(input).projects, (item) => {
    const data = record(item);
    return { ...projectSchema.parse(data), role: string(data.role) };
  }),
}));
const embedMeSchema = parser((input) => {
  const data = record(input);
  return { user: publicUserSchema.parse(data.user), kind: literal(data.kind, 'embed') };
});
const sessionEvents = ['sign-in', 'sign-out'] as const;
const sessionMessageSchema = parser((input) => ({
  type: oneOf(record(input).type, sessionEvents),
}));
const threadIdPattern = /^[\w-]{1,120}$/;
const systemModes = ['light', 'dark'] as const;
const parentMessageSchema = parser((input) => {
  const data = record(input);
  return {
    type: string(data.type, { max: 60 }),
    ...(data.theme !== undefined ? { theme: themeOverridesSchema.parse(data.theme) } : {}),
    ...(data.url !== undefined ? { url: string(data.url, { max: 1500 }) } : {}),
    ...(data.threadId !== undefined
      ? { threadId: string(data.threadId, { regex: threadIdPattern }) }
      : {}),
    ...(data.systemMode !== undefined ? { systemMode: oneOf(data.systemMode, systemModes) } : {}),
    ...(data.context !== undefined ? { context: contextSchema.parse(data.context) } : {}),
    ...(data.found !== undefined ? { found: boolean(data.found) } : {}),
    ...(data.threadIds !== undefined
      ? {
          threadIds: array(data.threadIds, (item) => string(item, { regex: threadIdPattern }), {
            max: maxPins,
          }),
        }
      : {}),
  };
});
const connectionStore = createConnectionStore(
  `feedback-embed:${projectId}:${parentOrigin}`,
  location.origin,
);
function Toolbar({ boot }: { boot: ToolbarBootContext }) {
  const initialUser = useMemo(() => {
    const parsed = publicUserSchema.safeParse(boot.initialSession?.user);
    return parsed.success ? parsed.data : null;
  }, [boot.initialSession]);
  const initialCookieStatus =
    boot.initialSession?.status === 'available' && initialUser
      ? 'available'
      : boot.initialSession?.status === 'unavailable' || boot.initialSession?.status === 'blocked'
        ? boot.initialSession.status
        : 'checking';
  const [expanded, setExpanded] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [mini, setMini] = useState(false);
  const [showPins, setShowPins] = useState(false);
  const [connection, setAuth] = useState(connectionStore.read);
  const [sessionUser, setSessionUser] = useState<User | null>(initialUser);
  const [verified, setVerified] = useState(false);
  const [verifiedUserId, setVerifiedUserId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(boot.initialConnecting || connectRequested);
  const [cookieStatus, setCookieStatus] = useState<
    'checking' | 'available' | 'unavailable' | 'blocked'
  >(initialCookieStatus);
  const auth = useMemo(
    () =>
      sessionUser && cookieStatus === 'available'
        ? { user: sessionUser }
        : cookieStatus === 'unavailable'
          ? connection
          : null,
    [sessionUser, connection, cookieStatus],
  );
  const [projectName, setProjectName] = useState(boot.project?.name ?? 'Feedback');
  const [theme, setTheme] = useState<Theme>(boot.project?.theme ?? defaultTheme);
  const [systemMode, setSystemMode] = useState<'light' | 'dark' | null>(null);
  const [overrides, setOverrides] = useState<ThemeOverrides>({});
  const [page, setPage] = useState('');
  const [matchedAnchors, setMatchedAnchors] = useState<{ url: string; threadIds: string[] }>({
    url: '',
    threadIds: [],
  });
  const [screen, setScreen] = useState<'list' | 'selecting' | 'compose' | 'thread'>('list');
  const [context, setContext] = useState<Context | null>(null);
  const [threads, setThreads, cachedThreads] = useMutationState<Thread[]>([]);
  const [activeDetail, setActiveDetail, cachedDetail] = useMutationState<Thread | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const loadedPages = useRef(false);
  const [jobs, setJobs, cachedJobs] = useMutationState<Work[]>([]);
  const [role, setRole] = useState('viewer');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [selectionUnavailable, setSelectionUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const selecting = Boolean(auth && expanded && screen === 'selecting');
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<{
    id: string;
    clientId: string;
    code: string;
    interval: number;
    url: string;
    expires: number;
  } | null>(null);
  const version = useRef(0);
  const detailVersion = useRef(0);
  const lastProjectsFetch = useRef(0);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  const active =
    activeDetail?.id === activeId ? activeDetail : threads.find((thread) => thread.id === activeId);
  const resolvedTheme = useMemo(
    () => themeSchema.parse({ ...theme, ...overrides }),
    [theme, overrides],
  );
  const appliedTheme = useMemo(
    () =>
      resolvedTheme.mode === 'system' && systemMode
        ? { ...resolvedTheme, mode: systemMode }
        : resolvedTheme,
    [resolvedTheme, systemMode],
  );
  const latestAuth = useRef(connection);
  const latestSession = useRef(sessionUser);
  latestSession.current = sessionUser;
  const authenticated = useRef(Boolean(auth));
  authenticated.current = Boolean(auth);
  const api = useCallback(
    async (path: string, options: { method?: string; body?: unknown } = {}) => {
      if (latestSession.current) return request(path, { ...options, headers: embedHeaders });
      const current = await connectionStore.current();
      if (current.token !== latestAuth.current?.token) {
        latestAuth.current = current;
        setAuth(current);
      }
      return request(path, { ...options, token: current.token });
    },
    [],
  );
  const checkingSession = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const checkSession = useCallback(async () => {
    if (checkingSession.current || document.hidden) return;
    checkingSession.current = true;
    try {
      const response = embedMeSchema.parse(await request('/api/me', { headers: embedHeaders }));
      if (mounted.current) {
        setCookieStatus('available');
        setSessionUser((previous) =>
          previous?.id === response.user.id && previous.name === response.user.name
            ? previous
            : response.user,
        );
      }
    } catch (failure) {
      if (mounted.current) {
        setSessionUser(null);
        setCookieStatus(
          failure instanceof ApiError && failure.status === 401 ? 'unavailable' : 'blocked',
        );
      }
    } finally {
      checkingSession.current = false;
    }
  }, []);
  const refresh = useCallback(
    async (options: { includeProjects?: boolean } = {}) => {
      if (!auth || document.hidden) return;
      const current = ++version.current;
      const query = new URLSearchParams({ status: 'open', origin: parentOrigin, events: '0' });
      const shouldFetchProjects =
        options.includeProjects === true ||
        lastProjectsFetch.current === 0 ||
        Date.now() - lastProjectsFetch.current >= 30_000;
      const [list, projects] = await Promise.all([
        api(`/api/projects/${projectId}/threads?${query.toString()}`),
        shouldFetchProjects ? api('/api/projects') : Promise.resolve(null),
      ]);
      if (current !== version.current) return;
      const data = threadPageSchema.parse(list);
      const ids = cachedThreads.current
        .filter(
          (thread) =>
            new URL(thread.context.url).origin === parentOrigin &&
            !data.threads.some((fresh) => fresh.id === thread.id),
        )
        .map((thread) => thread.id);
      const batches = Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) =>
        ids.slice(index * 50, index * 50 + 50),
      );
      const retained = await Promise.all(
        batches.map(async (batch) => {
          const criteria = new URLSearchParams(query);
          criteria.set('ids', batch.join(','));
          criteria.set('jobs', '0');
          return threadBatchSchema.parse(
            await api(`/api/projects/${projectId}/threads?${criteria.toString()}`),
          ).threads;
        }),
      );
      if (current !== version.current) return;
      const nextThreads = [...data.threads, ...retained.flat()];
      const currentActiveId = activeIdRef.current;
      let latest: { thread: Thread; jobs: Work[] } | null = null;
      if (currentActiveId) {
        const listThread = nextThreads.find((thread) => thread.id === currentActiveId);
        const cached = cachedDetail.current;
        const threadChanged =
          !listThread || cached?.id !== currentActiveId || listThread.revision > cached.revision;
        const jobSignature = (items: Work[]) =>
          items
            .filter((job) => job.threadId === currentActiveId)
            .map((job) => `${job.id}:${job.status}:${job.updatedAt}`)
            .join('|');
        const jobsChanged = jobSignature(data.jobs) !== jobSignature(cachedJobs.current);
        if (threadChanged || jobsChanged) {
          const detailResponse = await api(`/api/threads/${currentActiveId}`);
          if (current !== version.current) return;
          latest = threadDetailSchema.parse(detailResponse);
        }
      }
      const mergedThreads = latest
        ? nextThreads.map((thread) =>
            thread.id === latest.thread.id ? newestThread(latest.thread, [thread]) : thread,
          )
        : nextThreads;
      const mergedJobs = latest
        ? [...data.jobs.filter((job) => job.threadId !== latest.thread.id), ...latest.jobs]
        : data.jobs;
      if (latest?.thread.id === activeIdRef.current) {
        setActiveDetail(newestThread(latest.thread, [cachedDetail.current]));
      }
      setThreads(mergedThreads);
      if (!loadedPages.current) setNextBefore(data.nextBefore);
      setJobs(mergedJobs);
      if (projects !== null) {
        lastProjectsFetch.current = Date.now();
        const own = projectsResponseSchema
          .parse(projects)
          .projects.find((item) => item.id === projectId);
        setRole(own?.role ?? 'viewer');
        setVerified(Boolean(own));
        setVerifiedUserId(own ? (auth.user?.id ?? null) : null);
        if (own) {
          setTheme(own.theme);
          setConnecting(false);
        }
      }
    },
    [auth, api, cachedDetail, cachedJobs, cachedThreads, setActiveDetail, setJobs, setThreads],
  );
  useEffect(() => {
    if (initialCookieStatus !== 'available') void checkSession();
    const recheck = () => {
      if (!document.hidden && !authenticated.current) void checkSession();
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('feedback-session');
      channel.addEventListener('message', (event: MessageEvent<unknown>) => {
        const parsed = sessionMessageSchema.safeParse(event.data);
        if (!parsed.success) return;
        if (parsed.data.type === 'sign-in') {
          if (!authenticated.current) void checkSession();
        } else if (latestSession.current) {
          version.current++;
          detailVersion.current++;
          lastProjectsFetch.current = 0;
          latestSession.current = null;
          setSessionUser(null);
          setCookieStatus('unavailable');
          setVerified(false);
          setVerifiedUserId(null);
          loadedPages.current = false;
          setNextBefore(null);
          setThreads([]);
          setJobs([]);
          setActiveDetail(null);
        }
      });
    } catch {
      /* BroadcastChannel may be unavailable in restricted contexts. */
    }
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
      channel?.close();
    };
  }, [checkSession, initialCookieStatus, setActiveDetail, setJobs, setThreads]);
  useEffect(() => {
    if (cookieStatus !== 'blocked') return;
    const retry = window.setInterval(() => {
      void checkSession();
    }, 5000);
    return () => {
      window.clearInterval(retry);
    };
  }, [checkSession, cookieStatus]);
  useEffect(() => {
    send({
      type: 'feedback:visibility',
      visible: configured && (Boolean(auth && verified) || connecting),
    });
    if (!auth) {
      setSelectionUnavailable(false);
      setShowPins(false);
      setVerified(false);
      send({ type: 'feedback:clear' });
    }
  }, [auth, verified, connecting, configured]);
  useEffect(() => {
    document.documentElement.classList.add('toolbar-document');
    void request(
      `/api/embed/${encodeURIComponent(projectId)}?origin=${encodeURIComponent(parentOrigin)}`,
    )
      .then((result) => {
        const info = publicProjectSchema.parse(result);
        setProjectName(info.name);
        setTheme(info.theme);
        send({ type: 'feedback:ready' });
      })
      .catch((failure: unknown) => {
        setError(messageOf(failure));
        setExpanded(true);
        // Parent configuration is also needed to show metadata errors in the correct system mode.
        send({ type: 'feedback:ready' });
      });
  }, []);
  useLayoutEffect(() => {
    applyToolbarTheme(appliedTheme);
  }, [appliedTheme]);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => {
      applyToolbarTheme(appliedTheme);
    };
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
    };
  }, [appliedTheme]);
  useEffect(() => {
    send({
      type: 'feedback:resize',
      width: expanded ? 382 : mini ? 56 : 280,
      height: selecting ? (error || selectionUnavailable ? 144 : 80) : expanded ? 636 : 56,
    });
  }, [expanded, mini, selecting, error, selectionUnavailable]);
  useEffect(() => {
    if (!auth) {
      lastProjectsFetch.current = 0;
      return;
    }
    const fail = (failure: unknown) => {
      setVerified(false);
      lastProjectsFetch.current = 0;
      if (failure instanceof ApiError && [401, 403].includes(failure.status)) {
        lastProjectsFetch.current = 0;
        if (latestSession.current) {
          latestSession.current = null;
          setSessionUser(null);
          setCookieStatus(failure.status === 401 ? 'unavailable' : 'blocked');
        } else {
          connectionStore.clear();
          latestAuth.current = null;
          setAuth(null);
        }
        setThreads([]);
        setJobs([]);
        setActiveDetail(null);
      } else if (
        !latestSession.current &&
        (!connectionStore.read() || (failure instanceof ConnectionError && failure.terminal))
      ) {
        lastProjectsFetch.current = 0;
        connectionStore.clear();
        latestAuth.current = null;
        setAuth(null);
        setThreads([]);
        setJobs([]);
        setActiveDetail(null);
      }
      setError(messageOf(failure));
    };
    if (!document.hidden) void refresh().catch(fail);
    const timer = setInterval(() => {
      if (!document.hidden) void refresh().catch(fail);
    }, 5000);
    const onActive = () => {
      if (!document.hidden) void refresh({ includeProjects: true }).catch(fail);
    };
    window.addEventListener('focus', onActive);
    document.addEventListener('visibilitychange', onActive);
    const counter = version;
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onActive);
      document.removeEventListener('visibilitychange', onActive);
      counter.current++;
    };
  }, [auth, refresh, page, setActiveDetail, setJobs, setThreads]);
  useEffect(() => {
    if (!auth || !activeId) {
      detailVersion.current++;
      return;
    }
    const listThread = cachedThreads.current.find((thread) => thread.id === activeId);
    const cached = cachedDetail.current;
    if (
      cached?.id === activeId &&
      (listThread === undefined || listThread.revision <= cached.revision)
    ) {
      return;
    }
    const current = ++detailVersion.current;
    void api(`/api/threads/${activeId}`)
      .then((result) => {
        if (current !== detailVersion.current || activeIdRef.current !== activeId) return;
        const latest = threadDetailSchema.parse(result);
        const thread = newestThread(latest.thread, [
          cachedDetail.current,
          ...cachedThreads.current,
        ]);
        setActiveDetail(thread);
        setThreads((previous) =>
          previous.map((item) => (item.id === thread.id ? newestThread(thread, [item]) : item)),
        );
        setJobs((previous) => {
          const other = previous.filter((job) => job.threadId !== thread.id);
          const existing = previous.filter((job) => job.threadId === thread.id);
          const updated = latest.jobs.map((job) => newestJob(job, existing));
          return [...other, ...updated];
        });
      })
      .catch((failure: unknown) => {
        if (current !== detailVersion.current || activeIdRef.current !== activeId) return;
        setError(messageOf(failure));
      });
    const counter = detailVersion;
    return () => {
      counter.current++;
    };
  }, [auth, activeId, api, cachedDetail, cachedThreads, setActiveDetail, setJobs, setThreads]);
  const receive = useEffectEvent((event: MessageEvent<unknown>) => {
    if (!boundedMessage(event.data)) return;
    const result = parentMessageSchema.safeParse(event.data);
    if (!result.success) return;
    const data = result.data;
    if (data.type === 'feedback:anchors-found' && data.url === page && data.threadIds)
      setMatchedAnchors({ url: page, threadIds: data.threadIds });
    if (data.type === 'feedback:open-thread' && pinsAuthorized && showPins && data.url === page) {
      const thread = threads.find(
        (thread) =>
          thread.id === data.threadId && pageThreads.some((item) => item.id === thread.id),
      );
      if (!thread) return;
      setActiveDetail(null);
      setActiveId(thread.id);
      setScreen('thread');
      setExpanded(true);
      setDraft('');
      setContext(null);
      setError('');
      send({ type: 'feedback:clear' });
    }
    if (
      (data.type === 'feedback:configure' || data.type === 'feedback:system-theme') &&
      data.systemMode
    )
      setSystemMode(data.systemMode);
    if (data.type === 'feedback:connect' && !auth) {
      setConnecting(true);
      void checkSession();
    }
    if (data.type === 'feedback:configure') {
      setConfigured(true);
      version.current++;
      detailVersion.current++;
      cachedThreads.current = [];
      setActiveDetail(null);
      setOverrides(data.theme ?? {});
      setPage(data.url ?? '');
      setShowPins(false);
      loadedPages.current = false;
      setNextBefore(null);
      setThreads([]);
    }
    if (data.type === 'feedback:navigation') {
      version.current++;
      detailVersion.current++;
      cachedThreads.current = [];
      setActiveDetail(null);
      setPage(data.url ?? '');
      setShowPins(false);
      loadedPages.current = false;
      setNextBefore(null);
      setThreads([]);
      setScreen('list');
      setActiveId(null);
      setDraft('');
      setContext(null);
      send({ type: 'feedback:clear' });
    }
    if (data.type === 'feedback:selected' && auth && data.context) {
      setContext(data.context);
      setScreen('compose');
      setDraft('');
      setError('');
    }
    if (data.type === 'feedback:selection-cancelled') setScreen('list');
    if (data.type === 'feedback:selection-unavailable' && screen === 'selecting')
      setSelectionUnavailable(true);
    if (data.type === 'feedback:anchor-status' && data.found === false)
      setError('This element moved or is ambiguous. The original context is still attached.');
  });
  useEffect(() => {
    const handler = (event: MessageEvent<unknown>) => {
      if (event.origin !== parentOrigin || event.source !== parent) return;
      receive(event);
    };
    return boot.subscribeMessages(handler);
  }, [boot]);
  useEffect(() => {
    if (!pending) return;
    const state = { cancelled: false, checking: false };
    let pollingInterval = pending.interval;
    const isCancelled = () => state.cancelled;
    const check = async () => {
      if (state.checking || state.cancelled) return;
      state.checking = true;
      try {
        if (pending.expires < Date.now()) throw new Error('Sign-in request expired. Try again.');
        const result = await exchangeConnection(location.origin, pending.clientId, {
          deviceCode: pending.id,
        });
        if (result.pending) {
          if (result.slowDown) pollingInterval += 5;
          return;
        }
        if (result.connection && !isCancelled()) {
          connectionStore.start(result.connection);
          latestAuth.current = result.connection;
          setAuth(result.connection);
          setPending(null);
          setError('');
        }
      } catch (failure) {
        if (!isCancelled()) {
          setError(messageOf(failure));
          setPending(null);
        }
      } finally {
        state.checking = false;
      }
    };
    let lastCheck = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - lastCheck >= pollingInterval * 1000) {
        lastCheck = Date.now();
        void check();
      }
    }, 1000);
    return () => {
      state.cancelled = true;
      clearInterval(timer);
    };
  }, [pending]);
  const signIn = async () => {
    const popup = window.open('about:blank', 'feedback-signin', 'popup,width=520,height=700');
    try {
      let info = pending;
      if (!info) {
        const grant = deviceConnectionSchema.parse(
          await request('/api/connections/start', {
            method: 'POST',
            body: { kind: 'embed', projectId, parentOrigin },
          }),
        );
        const destination = new URL(grant.verification_uri_complete);
        if (destination.origin !== location.origin || destination.pathname !== '/auth')
          throw new Error('Invalid approval URL.');
        info = {
          id: grant.device_code,
          clientId: grant.clientId,
          code: grant.user_code,
          interval: grant.interval,
          url: destination.href,
          expires: Date.now() + grant.expires_in * 1000,
        };
        setPending(info);
      }
      if (popup) popup.location.href = info.url;
      else setError('Allow popups, then click Sign in again.');
    } catch (failure) {
      popup?.close();
      setError(messageOf(failure));
    }
  };
  const select = () => {
    setExpanded(true);
    setError('');
    setSelectionUnavailable(false);
    if (!auth) return;
    if (role === 'viewer') {
      setError('You have view-only access to this project.');
      return;
    }
    setScreen('selecting');
    send({ type: 'feedback:select' });
  };
  const back = () => {
    setScreen('list');
    setActiveId(null);
    setActiveDetail(null);
    setDraft('');
    setError('');
    send({ type: 'feedback:clear' });
  };
  const collapse = () => {
    setExpanded(false);
    back();
  };
  const signOut = async () => {
    version.current++;
    detailVersion.current++;
    lastProjectsFetch.current = 0;
    cachedThreads.current = [];
    try {
      if (sessionUser) await request('/api/auth/sign-out', { method: 'POST', body: {} });
      await connectionStore.signOut();
    } finally {
      latestSession.current = null;
      setSessionUser(null);
      setVerified(false);
      setConnecting(false);
      latestAuth.current = null;
      setAuth(null);
      setThreads([]);
      loadedPages.current = false;
      setNextBefore(null);
      setJobs([]);
      back();
    }
  };
  const pinsAuthorized = Boolean(auth?.user && verified && auth.user.id === verifiedUserId);
  const pageThreads = useMemo(
    () =>
      threads.filter(
        (thread) =>
          thread.status === 'open' &&
          new URL(thread.context.url).origin === parentOrigin &&
          (thread.context.url === page ||
            (matchedAnchors.url === page && matchedAnchors.threadIds.includes(thread.id))),
      ),
    [threads, page, matchedAnchors],
  );
  useEffect(() => {
    send({
      type: 'feedback:anchors',
      url: page,
      items: pinsAuthorized
        ? threads
            .filter(
              (thread) =>
                thread.status === 'open' &&
                new URL(thread.context.url).origin === parentOrigin &&
                thread.context.url !== page &&
                thread.context.anchor.selector.length > 0,
            )
            .slice(0, maxPins)
            .map((thread) => ({ threadId: thread.id, selector: thread.context.anchor.selector }))
        : [],
    });
  }, [pinsAuthorized, threads, page]);
  useEffect(() => {
    send({
      type: 'feedback:pins',
      url: page,
      items:
        pinsAuthorized && showPins
          ? pageThreads
              .filter((thread) => thread.context.anchor.selector.length > 0)
              .slice(0, maxPins)
              .map((thread) => ({ threadId: thread.id, selector: thread.context.anchor.selector }))
          : [],
    });
    if (!pinsAuthorized) setShowPins(false);
  }, [pinsAuthorized, showPins, pageThreads, page]);
  const pinsToggle = (
    <Button
      variant={showPins ? 'secondary' : 'ghost'}
      size="icon-sm"
      aria-label={showPins ? 'Hide feedback pins' : 'Show feedback pins'}
      role="switch"
      aria-checked={showPins}
      title={`Pins for up to ${maxPins} loaded feedback threads`}
      disabled={!pinsAuthorized}
      onClick={() => {
        setShowPins((current) => !current);
      }}
    >
      <MapPin className="size-4" />
    </Button>
  );
  const mutationContext = JSON.stringify([page, auth?.user?.id]);
  const currentContext = useRef(mutationContext);
  const focusedThread = useRef(activeId);
  useEffect(() => {
    currentContext.current = mutationContext;
    focusedThread.current = activeId;
  }, [mutationContext, activeId]);
  const workKeys = useRef(new Map<string, string>());
  const acceptThread = (result: unknown, created = false) => {
    if (currentContext.current !== mutationContext) return null;
    const received = threadEnvelopeSchema.parse(result).thread;
    const thread = newestThread(received, [cachedDetail.current, ...cachedThreads.current]);
    version.current++;
    detailVersion.current++;
    const exists = cachedThreads.current.some((item) => item.id === thread.id);
    cachedThreads.current = exists
      ? cachedThreads.current.map((item) => (item.id === thread.id ? thread : item))
      : created
        ? [thread, ...cachedThreads.current]
        : cachedThreads.current;
    setThreads(cachedThreads.current);
    if (created || focusedThread.current === thread.id) setActiveDetail(thread);
    setError('');
    return thread;
  };
  const acceptJob = (result: unknown) => {
    if (currentContext.current !== mutationContext) return null;
    const response = jobEnvelopeSchema.parse(result);
    if (response.thread) acceptThread({ thread: response.thread });
    const job = newestJob(response.job, cachedJobs.current);
    version.current++;
    detailVersion.current++;
    setJobs((previous) =>
      previous.some((item) => item.id === job.id)
        ? previous.map((item) => (item.id === job.id ? job : item))
        : [...previous, job],
    );
    setError('');
    return job;
  };
  const sendWork = async (thread: Thread) => {
    setError('');
    const job = acceptJob(await requestWork(thread, workKeys.current, api));
    if (job?.status === 'queued') toast.success('Queued.');
    else if (job) toast.message(`Work ${job.status}.`);
  };
  const displayedError =
    error ||
    (auth && screen === 'selecting' && selectionUnavailable
      ? 'This element cannot be identified reliably. Select a containing element.'
      : '');
  return (
    <TooltipProvider>
      <Toaster position="top-center" theme={appliedTheme.mode} />
      {selecting ? (
        <section
          aria-label="Element selection"
          className="m-1 flex h-[calc(100dvh-8px)] flex-col overflow-auto rounded-lg border bg-card shadow-sm"
        >
          <div className="flex shrink-0 items-center gap-1 px-2 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium">Select an element</p>
              <p className="mt-1 text-[10px] text-muted-foreground">Tap or click the page</p>
            </div>
            <Button variant="ghost" size="sm" aria-label="Cancel selection" onClick={back}>
              Cancel
            </Button>
            <IconAction label="Minimize toolbar" onClick={collapse}>
              <X className="size-4" />
            </IconAction>
          </div>
          {displayedError ? (
            <p role="alert" className="px-3 pb-3 text-[11px] leading-4 text-destructive">
              {displayedError}
            </p>
          ) : null}
        </section>
      ) : !expanded ? (
        <div
          className={`m-1 flex h-12 items-center justify-between rounded-lg border bg-card shadow-sm ${mini ? 'justify-center' : 'px-2'}`}
        >
          {mini ? (
            <IconAction
              label="Open feedback"
              onClick={() => {
                setMini(false);
                setExpanded(true);
              }}
            >
              <MessageCircle className="size-4 text-primary" />
            </IconAction>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setExpanded(true);
                }}
                className="gap-2 text-xs"
              >
                <MessageCircle className="size-4 text-primary" />
                Feedback
                <Badge variant="secondary" className="px-1.5 text-[9px]">
                  {pageThreads.length}
                </Badge>
              </Button>
              <span className="h-4 border-l" />
              {pinsToggle}
              <IconAction label="Select an element" onClick={select}>
                <Target className="size-4" />
              </IconAction>
              <IconAction
                label="Minimize to icon"
                onClick={() => {
                  setMini(true);
                }}
              >
                <X className="size-3" />
              </IconAction>
            </>
          )}
        </div>
      ) : (
        <section className="m-1 flex h-[calc(100dvh-8px)] max-h-[628px] flex-col overflow-hidden rounded-lg border bg-card shadow-sm">
          <header className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-3 sm:px-5 sm:py-4">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {['thread', 'compose'].includes(screen) ? (
                <IconAction label="Back to feedback" onClick={back}>
                  <ArrowLeft className="size-4" />
                </IconAction>
              ) : (
                <MessageCircle className="size-4 text-primary" />
              )}
              <div className="min-w-0 text-sm font-medium">
                Feedback
                <p
                  className="mt-0.5 truncate text-[10px] font-normal text-muted-foreground"
                  title={projectName}
                >
                  {projectName}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {pinsToggle}
              <IconAction label="Minimize toolbar" onClick={collapse}>
                <X className="size-4" />
              </IconAction>
            </div>
          </header>
          {displayedError ? (
            <p
              role="alert"
              className="mx-4 mt-3 rounded-lg border bg-muted/40 p-3 text-[11px] leading-5 text-destructive"
            >
              {displayedError}
            </p>
          ) : null}
          {!auth ? (
            <div className="flex-1 overflow-auto">
              <Empty title="Sign in">
                <Button onClick={() => void signIn()} size="sm">
                  Sign in to Feedback <ArrowUpRight />
                </Button>
                {pending ? (
                  <p className="text-[10px] text-muted-foreground">
                    Approval code: {pending.code}. Confirm this code in the sign-in window.
                  </p>
                ) : null}
              </Empty>
            </div>
          ) : screen === 'compose' && context ? (
            <div className="flex-1 overflow-auto p-5">
              <div className="mb-5 rounded-lg border bg-muted/40 p-3">
                <code className="break-all text-[10px] text-primary">
                  {context.anchor.selector}
                </code>
                <p className="mt-2 line-clamp-3 text-[11px] leading-5 text-muted-foreground">
                  {context.anchor.text || context.anchor.tag}
                </p>
              </div>
              <form
                className="grid gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (busy) return;
                  setError('');
                  setBusy(true);
                  void api(`/api/projects/${projectId}/threads`, {
                    method: 'POST',
                    body: { context, body: draft },
                  })
                    .then((result) => {
                      const thread = acceptThread(result, true);
                      if (!thread) return;
                      setActiveId(thread.id);
                      setScreen('thread');
                      setDraft('');
                    })
                    .catch((failure: unknown) => {
                      setError(messageOf(failure));
                    })
                    .finally(() => {
                      setBusy(false);
                    });
                }}
              >
                <Label htmlFor="comment" className="text-xs">
                  What would you like to change?
                </Label>
                <Textarea
                  id="comment"
                  value={draft}
                  onChange={(event) => {
                    setDraft(event.target.value);
                  }}
                  placeholder="Describe the change…"
                  maxLength={8000}
                  required
                  className="min-h-32 text-xs leading-6"
                  autoFocus
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] text-muted-foreground">
                    Visible to project members
                  </span>
                  <Button type="submit" disabled={busy || !draft.trim()} size="sm">
                    {busy ? <Loader2 className="animate-spin" /> : null}
                    {busy ? 'Posting…' : 'Post feedback'} <ArrowUpRight />
                  </Button>
                </div>
              </form>
            </div>
          ) : screen === 'thread' && active ? (
            <Conversation
              key={active.id}
              compact
              thread={active}
              job={jobs.filter((job) => job.threadId === active.id).at(-1)}
              role={role}
              actorId={auth.user?.id}
              onReply={async (body) => {
                acceptThread(
                  await api(`/api/threads/${active.id}/messages`, {
                    method: 'POST',
                    body: { body },
                  }),
                );
              }}
              onReact={async (messageId, emoji) => {
                acceptThread(
                  await api(`/api/threads/${active.id}/reactions`, {
                    method: 'POST',
                    body: { messageId, emoji },
                  }),
                );
              }}
              onSend={() => sendWork(active)}
              onResolve={async () => {
                acceptThread(
                  await api(`/api/threads/${active.id}`, {
                    method: 'PATCH',
                    body: { status: active.status === 'open' ? 'resolved' : 'open' },
                  }),
                );
              }}
              onHighlight={() => {
                send({ type: 'feedback:highlight', selector: active.context.anchor.selector });
              }}
              onCancel={async () => {
                const job = jobs.filter((job) => job.threadId === active.id).at(-1);
                if (job) {
                  acceptJob(await api(`/api/work/${job.id}/cancel`, { method: 'POST', body: {} }));
                }
              }}
            />
          ) : (
            <>
              <div className="flex items-center justify-between border-b px-5 py-3">
                <span className="eyebrow text-[9px]">On this page</span>
                {role !== 'viewer' ? (
                  <Button variant="outline" size="xs" onClick={select}>
                    <Plus className="size-3" />
                    New feedback
                  </Button>
                ) : null}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto">
                {pageThreads.length ? (
                  pageThreads.map((thread) => {
                    const job = jobs.filter((job) => job.threadId === thread.id).at(-1);
                    return (
                      <Button
                        key={thread.id}
                        variant="ghost"
                        className="h-auto w-full flex-col items-start gap-2 whitespace-normal rounded-none border-b px-5 py-4 text-left font-normal last:border-b-0"
                        onClick={() => {
                          setActiveId(thread.id);
                          setScreen('thread');
                          setError('');
                        }}
                      >
                        <span data-feedback-content className="line-clamp-2 text-xs leading-6">
                          {thread.messages[0]?.body}
                        </span>
                        <span className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                          <span data-feedback-content>{thread.messages[0]?.author}</span>
                          <span>·</span>
                          {relativeTime(thread.updatedAt)}
                          <Badge variant="secondary" className="text-[9px]">
                            {thread.messageCount ?? thread.messages.length} messages
                          </Badge>
                          {job ? <JobBadge job={job} /> : null}
                          <UnsubmittedFeedback thread={thread} job={job} />
                        </span>
                      </Button>
                    );
                  })
                ) : (
                  <Empty
                    title="No feedback"
                    description="Select an element to leave feedback."
                    symbol={<Target className="size-5" />}
                  >
                    {role !== 'viewer' ? (
                      <Button size="sm" onClick={select}>
                        <Plus />
                        Leave feedback
                      </Button>
                    ) : (
                      <p className="text-xs text-muted-foreground">You have view-only access.</p>
                    )}
                  </Empty>
                )}
                {nextBefore ? (
                  <Button
                    variant="ghost"
                    className="m-4"
                    size="sm"
                    onClick={() => {
                      const current = ++version.current;
                      const params = new URLSearchParams({
                        status: 'open',
                        before: String(nextBefore),
                        origin: parentOrigin,
                        events: '0',
                        jobs: '0',
                      });
                      void api(`/api/projects/${projectId}/threads?${params.toString()}`)
                        .then((result) => {
                          if (current !== version.current) return;
                          const page = olderThreadsSchema.parse(result);
                          loadedPages.current = true;
                          setNextBefore(page.nextBefore);
                          setThreads((previous) => [
                            ...previous,
                            ...page.threads.filter(
                              (thread) => !previous.some((current) => current.id === thread.id),
                            ),
                          ]);
                        })
                        .catch((failure: unknown) => {
                          setError(messageOf(failure));
                        });
                    }}
                  >
                    Load earlier feedback
                  </Button>
                ) : null}
              </div>
            </>
          )}
          <footer className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 text-[10px] text-muted-foreground sm:px-5 sm:py-3">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span className="truncate" data-feedback-content title={auth?.user?.name}>
                {auth?.user?.name ?? ''}
              </span>
            </span>
            {auth ? (
              <Button
                variant="ghost"
                size="xs"
                className="h-5 text-[10px]"
                onClick={() =>
                  void signOut().catch((failure: unknown) => {
                    setError(messageOf(failure));
                  })
                }
              >
                Sign out
              </Button>
            ) : null}
          </footer>
        </section>
      )}
    </TooltipProvider>
  );
}
let toolbarMounted = false;
export function mountToolbar(boot: ToolbarBootContext): void {
  if (toolbarMounted) return;
  toolbarMounted = true;
  const nonce =
    document.querySelector('meta[name=csp-nonce]')?.getAttribute('content') ?? undefined;
  createRoot(rootElement()).render(
    <CSPProvider nonce={nonce}>
      <Toolbar boot={boot} />
    </CSPProvider>,
  );
}
