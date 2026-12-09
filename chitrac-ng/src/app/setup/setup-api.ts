export type StartupMode = 'normal' | 'setup' | 'seeding' | 'restarting';
export type SetupStep = 'machine' | 'item' | 'operator' | 'shift' | 'user';

export class SetupRequestError extends Error {
  constructor(message: string, readonly step?: SetupStep) { super(message); }
}

async function setupRequest(path: string, options: RequestInit, timeout: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(`/api/init/${path}`, { cache: 'no-store', ...options, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function readStartupMode(): Promise<StartupMode> {
  const response = await setupRequest('status', {}, 5000);
  const status = await response.json();
  if (response.status === 404 && status.code === 'INIT_MODE_UNAVAILABLE') return 'normal';
  if (response.ok && (status.state === 'setup' || status.state === 'seeding' || status.state === 'restarting')) {
    return status.state;
  }
  throw new Error('Could not check ChiTrac setup status.');
}

function setupPost(path: string, payload: object, timeout: number): Promise<Response> {
  return setupRequest(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, timeout);
}

export interface WizardOptions<T> {
  configured: SetupStep[];
  templates: Partial<T>;
  existing: Partial<T>;
  roles: string[];
  pending: boolean;
  planCounts?: Partial<Record<SetupStep, number>>;
}

export async function openCustomSetup<T>(): Promise<WizardOptions<T>> {
  const response = await setupPost('wizard/open', {}, 10000);
  const result = await response.json().catch((): null => null);
  if (response.ok && result) return result;
  throw new SetupRequestError(result?.error || 'Could not open custom setup.');
}

export async function loadDefaultConfiguration(): Promise<'seeding' | 'restarting' | 'normal'> {
  return readApplyResult(await setupPost('defaults', {}, 45000));
}

export async function saveCustomSetup<T>(draft: T, resume: boolean): Promise<'seeding' | 'restarting' | 'normal'> {
  return readApplyResult(await setupPost('wizard/apply', resume ? { resume } : { draft }, 120000));
}

async function readApplyResult(response: Response): Promise<'seeding' | 'restarting' | 'normal'> {
  const result = await response.json().catch((): null => null);
  if (response.status === 202 && result?.state === 'restarting') return 'restarting';
  if (response.status === 409 && result?.state === 'seeding') return 'seeding';
  if (response.status === 404 && result?.code === 'INIT_MODE_UNAVAILABLE') return 'normal';
  const message = typeof result?.error === 'string' ? result.error : 'Could not load defaults. Check the server connection and try again.';
  throw new SetupRequestError(message, result?.step);
}
