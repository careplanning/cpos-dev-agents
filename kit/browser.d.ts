export interface ApiClientConfig {
  baseUrl?: string;
  credentials?: RequestCredentials;
  defaultHeaders?: HeadersInit;
  getDynamicHeaders?: () => HeadersInit | Promise<HeadersInit>;
  fetchImpl?: typeof fetch;
  facilityId?: string;
}

export interface ApiRequestOptions extends RequestInit {
  query?: Record<string, string | number | boolean | undefined | null>;
  facilityId?: string;
}

export interface ApiClient {
  get<T>(path: string, init?: ApiRequestOptions): Promise<T>;
  post<T>(path: string, body?: unknown, init?: ApiRequestOptions): Promise<T>;
  put<T>(path: string, body?: unknown, init?: ApiRequestOptions): Promise<T>;
  patch<T>(path: string, body?: unknown, init?: ApiRequestOptions): Promise<T>;
  delete<T>(path: string, init?: ApiRequestOptions): Promise<T>;
  raw<T = Response>(path: string, init?: ApiRequestOptions): Promise<T>;
}

export declare class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(message: string, status: number, body: unknown);
}

export declare function createApiClient(config?: ApiClientConfig): ApiClient;
export declare const apiRaw: ApiClient;
