export interface RouteOptions {
  tmp?: boolean;
}

export interface FeedbackRouteOptions extends RouteOptions {
  link?: string;
}

export interface SettingsRouteOptions extends RouteOptions {
  from?: string;
}

function appendQuery(pathname: string, params: URLSearchParams): string {
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function homePath(options?: RouteOptions): string {
  const params = new URLSearchParams();
  if (options?.tmp) params.set("tmp", "true");
  return appendQuery("/", params);
}

export function docPath(docId: string, options?: RouteOptions): string {
  const params = new URLSearchParams();
  if (options?.tmp) params.set("tmp", "true");
  return appendQuery(`/d/${docId}`, params);
}

export function feedbackPath(
  docId: string,
  options?: FeedbackRouteOptions,
): string {
  const params = new URLSearchParams();
  if (options?.tmp) params.set("tmp", "true");
  if (options?.link) params.set("link", options.link);
  return appendQuery(`/d/${docId}/feedback`, params);
}

export function settingsPath(options?: SettingsRouteOptions): string {
  const params = new URLSearchParams();
  if (options?.from) params.set("from", options.from);
  if (options?.tmp) params.set("tmp", "true");
  return appendQuery("/settings", params);
}
