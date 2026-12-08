export interface FeedbackRouteOptions {
  reviewer?: string;
}

export interface SettingsRouteOptions {
  from?: string;
}

function appendQuery(pathname: string, params: URLSearchParams): string {
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function homePath(): string {
  return "/";
}

export function docPath(docId: string): string {
  return `/d/${docId}`;
}

export function feedbackPath(
  docId: string,
  options?: FeedbackRouteOptions,
): string {
  const params = new URLSearchParams();
  if (options?.reviewer) params.set("reviewer", options.reviewer);
  return appendQuery(`/d/${docId}/feedback`, params);
}

export function settingsPath(options?: SettingsRouteOptions): string {
  const params = new URLSearchParams();
  if (options?.from) params.set("from", options.from);
  return appendQuery("/settings", params);
}
