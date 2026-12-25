// TypeScript のアプリでこの入口を使うときは `npm install -D @types/express` を入れる (kit は依存を持たないので、自動では入らない)。
import express = require('express');
import type { Server } from 'node:http';
import type { CposAppManifest } from './manifest.js';

export type { CposAppManifest };
export type ScheduledTaskDeclaration = NonNullable<CposAppManifest['scheduledTasks']>[number];
export type WebhookEventDeclaration = NonNullable<CposAppManifest['webhookEvents']>[number];

export interface HealthPayload {
  status: 'ok';
  app: string;
  appEnv: string;
  revision: string | null;
  timestamp: string;
}
export interface BuildInfo {
  app: string;
  appEnv: string;
  revision: string | null;
  sha: string | null;
  shortSha: string | null;
  builtAt: string | null;
}
export function healthAppEnv(env?: NodeJS.ProcessEnv): string;
export function healthPayload(app: string, env?: NodeJS.ProcessEnv, now?: Date): HealthPayload;
export function buildInfo(app: string, env?: NodeJS.ProcessEnv): BuildInfo;
export interface ErrorLogFields {
  name: string;
  type: string | null;
  status: number | null;
  message: string;
}
export const INVALID_JSON_BODY_MESSAGE: 'invalid JSON body';
export function isBodyParseFailure(error: unknown): boolean;
export function errorLogFields(error: unknown, maxMessage?: number): ErrorLogFields;
export function formatErrorForLog(error: unknown): string;
/** True for the client's CposApiError and for any error that carries a response body (`body`). */
export function isUpstreamError(error: unknown): boolean;
/** The status to answer with. An upstream 401 or 403 becomes 502: the person is signed in, the app's own token or scope is at fault. */
export function httpStatusOfError(error: unknown): number;
/**
 * The text the browser gets. A 4xx error the app itself throws with a Japanese message is returned as written, so never put
 * a person's data in it. Upstream errors (see isUpstreamError) always get a fixed sentence for the status.
 */
export function japaneseErrorText(error: unknown, status: number, rawMessage: string): string;

export const SECURITY_HEADERS: Readonly<Record<string, string>>;
export const HSTS_HEADER_VALUE: string;
export function isHttpsRequest(req: Pick<express.Request, 'secure' | 'header'>): boolean;
export function securityHeaders(): express.RequestHandler;
export function maskPath(path: string): string;
export function noResponseWatchdog(thresholdMs?: number): express.RequestHandler;
/** Express 4 only: patches the routing layer of the given Express for the whole process, so a rejected async handler reaches the error handler. Returns false when nothing was patched (Express 5, or already patched). */
export function installAsyncRouteSafety(expressFn: typeof express): boolean;

export const TRIGGER_SECRET_HEADER: 'x-cpos-trigger-secret';
export const TRIGGER_TASK_HEADER: 'x-cpos-trigger-task';
export const TRIGGER_TIME_HEADER: 'x-cpos-trigger-time';
export const TRIGGER_SECRET_ENV: 'CPOS_TRIGGER_SECRET';
export function verifyTriggerSecret(expected?: string): express.RequestHandler;

export interface LoginGateOptions {
  cposBaseUrl: string;
  secret: string;
  mode?: 'auto' | 'cookie' | 'oauth' | 'token';
  appUrl?: string;
  appName?: string;
  sessionCookieName?: string;
  publicPaths?: string[];
  apiPrefix?: string;
  loginPath?: string;
  logoutPath?: string;
  afterLogout?: string;
  maxAgeSec?: number;
  fetch?: typeof globalThis.fetch;
  oauth?: { clientId?: string; callbackPath?: string; clientName?: string; scope?: string; revoke?: boolean };
}
export interface AppRouteRegistration {
  path: string;
  router: express.RequestHandler;
}
export interface CreateAppOptions {
  name: string;
  port: number;
  host?: string;
  routes?: AppRouteRegistration[];
  staticDir?: string;
  /** `baseUrl` は、待ち受けているアドレスにつながる URL (`host` に端末のアドレスを指定したときも、そのアドレス)。 */
  onReady?: (ctx: { baseUrl: string }) => void | Promise<void>;
  jsonLimit?: string;
  trustProxy?: boolean;
  preMiddleware?: express.RequestHandler[];
  /** Only include information suitable for the public health endpoint. */
  healthDetails?: Record<string, unknown> | (() => Record<string, unknown>);
  loginGate?: LoginGateOptions;
  /** Defaults to CPOS_TRIGGER_SECRET. Pass any app-specific scheduler secret here. Missing credentials reject every scheduler request. */
  triggerSecret?: string;
  /** Additional mounts protected by the scheduler secret. Defaults include /internal/tasks, /internal/triggers and /api/triggers. */
  triggerPaths?: string[];
}
/** 待ち受けているアドレスにつながる URL。全部のアドレスで待つときは手元の URL。 */
export function listeningUrl(address: { address: string; port: number }): string;
export interface CreateAppResult {
  app: express.Application;
  start(): Promise<Server>;
}
export function createApp(expressFn: typeof express, options: CreateAppOptions): Promise<CreateAppResult>;
