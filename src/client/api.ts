import type {
  ActionDto,
  AuditEntryDto,
  BaselineResult,
  CreateActionResult,
  DashboardDto,
  ElementListDto,
  LoginResponse,
  MeDto,
  ProgressEventDto,
  SnapshotDto,
} from '../shared/types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const unauthorizedHandlers = new Set<() => void>();

export function onUnauthorized(handler: () => void): () => void {
  unauthorizedHandlers.add(handler);
  return () => unauthorizedHandlers.delete(handler);
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  skipAuthHandler?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, skipAuthHandler, headers, ...rest } = options;
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...rest,
    headers: {
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(headers ?? {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (response.status === 401 && !skipAuthHandler) {
    for (const handler of unauthorizedHandlers) handler();
  }

  if (!response.ok) {
    let code = 'http_error';
    let message = `通信に失敗しました（HTTP ${response.status}）`;
    try {
      const parsed = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      if (parsed.error?.code) code = parsed.error.code;
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      // JSONでないエラーは既定メッセージのまま
    }
    throw new ApiError(response.status, code, message);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  me: () => request<MeDto>('/api/me', { skipAuthHandler: true }),
  authMode: () =>
    request<{ mode: 'password' | 'access' | 'oidc'; appEnv: string }>('/api/auth/mode', {
      skipAuthHandler: true,
    }),
  login: (password: string) =>
    request<LoginResponse>('/api/auth/login', {
      method: 'POST',
      body: { password },
      skipAuthHandler: true,
    }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  projects: () =>
    request<{
      projects: Array<{
        id: string;
        code: string;
        name: string;
        bac: number;
        asOfDate: string;
      }>;
    }>('/api/projects'),
  dashboard: (projectId: string, asOf?: string) =>
    request<DashboardDto>(
      `/api/projects/${encodeURIComponent(projectId)}/dashboard${
        asOf ? `?asOf=${encodeURIComponent(asOf)}` : ''
      }`,
    ),
  elements: (projectId: string) =>
    request<ElementListDto>(`/api/projects/${encodeURIComponent(projectId)}/elements`),
  events: (projectId: string) =>
    request<{ events: ProgressEventDto[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/events`,
    ),
  submitEvent: (
    projectId: string,
    body: {
      elementId: string;
      eventType: 'start' | 'complete' | 'quantity';
      quantity: number | null;
      occurredOn: string;
      note: string;
      evidenceRef: string;
    },
  ) =>
    request<{ event: { id: string; status: string } }>(
      `/api/projects/${encodeURIComponent(projectId)}/progress-events`,
      { method: 'POST', body },
    ),
  approveEvent: (eventId: string) =>
    request<DashboardDto>(`/api/progress-events/${encodeURIComponent(eventId)}/approve`, {
      method: 'POST',
    }),
  rejectEvent: (eventId: string) =>
    request<DashboardDto>(`/api/progress-events/${encodeURIComponent(eventId)}/reject`, {
      method: 'POST',
    }),
  addCost: (
    projectId: string,
    body: {
      kind: 'actual' | 'commit' | 'labor';
      workType: string;
      amount: number;
      period: string;
      note: string;
    },
  ) =>
    request<DashboardDto>(`/api/projects/${encodeURIComponent(projectId)}/costs`, {
      method: 'POST',
      body,
    }),
  createAction: (
    projectId: string,
    body: { cause: string; action: string; owner: string; dueDate: string; decision: string },
  ) =>
    request<CreateActionResult>(`/api/projects/${encodeURIComponent(projectId)}/actions`, {
      method: 'POST',
      body,
    }),
  createBaseline: (
    projectId: string,
    body: { label: string; adjustments: Array<{ monthIndex: number; pvAmount: number }> },
  ) =>
    request<BaselineResult>(`/api/projects/${encodeURIComponent(projectId)}/baselines`, {
      method: 'POST',
      body,
    }),
  recalculate: (projectId: string) =>
    request<DashboardDto>(`/api/projects/${encodeURIComponent(projectId)}/recalculate`, {
      method: 'POST',
    }),
  baselineMonths: (projectId: string) =>
    request<{
      baseline: { id: string; versionNo: number; label: string };
      months: Array<{ monthIndex: number; pvAmount: number }>;
    }>(`/api/projects/${encodeURIComponent(projectId)}/baseline-months`),
  snapshots: (projectId: string) =>
    request<{ snapshots: SnapshotDto[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/snapshots`,
    ),
  audit: (projectId: string) =>
    request<{ entries: AuditEntryDto[] }>(`/api/projects/${encodeURIComponent(projectId)}/audit`),
};

export type { ActionDto };
