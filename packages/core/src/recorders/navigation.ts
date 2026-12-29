import { SEMANTIC_KEY_RE } from "../privacy/invariants.js";
import type {
  HistoryLike,
  LocationLike,
  NavigationRecorderOptions,
  NavigationTargetLike,
  ParameterizedRoute,
  RecorderContext,
  RecorderPlugin,
  SemanticKey,
} from "../types.js";

function routeToTargetKey(route: ParameterizedRoute): SemanticKey {
  if (route === "/") {
    return "route.root";
  }
  const normalized = route
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "")
    .replace(/:/g, "")
    .replace(/[^a-z0-9._-]+/g, ".")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+|\.+$/g, "");

  const candidate = normalized.length > 0 ? `route.${normalized}` : "route.unknown";
  const truncated = candidate.slice(0, 128);
  return SEMANTIC_KEY_RE.test(truncated) ? truncated : "route.unknown";
}

function resolveDefaultTarget(): NavigationTargetLike | undefined {
  if (typeof globalThis.window !== "undefined") {
    return globalThis.window as unknown as NavigationTargetLike;
  }
  return undefined;
}

function readLocationUrl(location: LocationLike): string {
  if (typeof location.href === "string" && location.href.length > 0) {
    return location.href;
  }
  return `${location.pathname}${location.hash ?? ""}`;
}

function extractUrlArg(url: string | URL | null | undefined, target: NavigationTargetLike): string {
  if (typeof url === "string") {
    if (url.startsWith("#") && !url.startsWith("#/") && !url.startsWith("#!/")) {
      return target.location ? target.location.pathname : "/";
    }
    return url;
  }
  if (url instanceof URL) {
    return url.href;
  }
  if (target.location) {
    return readLocationUrl(target.location);
  }
  return "/";
}

export class NavigationRecorder implements RecorderPlugin {
  public readonly name = "navigation";
  private readonly explicitTarget: NavigationTargetLike | undefined;
  private readonly recordInitial: boolean;
  private ctx: RecorderContext | null = null;
  private activeTarget: NavigationTargetLike | null = null;
  private onPopOrHash: (() => void) | null = null;
  private activeHistory: HistoryLike | null = null;
  private originalPushState: HistoryLike["pushState"] | null = null;
  private originalReplaceState: HistoryLike["replaceState"] | null = null;
  private lastRoute: ParameterizedRoute | null = null;

  constructor(options: NavigationRecorderOptions = {}) {
    this.explicitTarget = options.target;
    this.recordInitial = options.record_initial ?? false;
  }

  recordRoute(rawUrl: string): ParameterizedRoute | null {
    if (this.ctx === null) {
      return null;
    }
    const route = this.ctx.sanitizeRoute(rawUrl);
    if (route === this.lastRoute) {
      return route;
    }
    this.lastRoute = route;
    this.ctx.record({
      type: "navigation",
      action: "route.change",
      target_key: routeToTargetKey(route),
      target_source: "route",
      route,
    });
    return route;
  }

  start(ctx: RecorderContext): void {
    if (this.ctx !== null) {
      return;
    }
    this.ctx = ctx;
    this.lastRoute = null;

    const target = this.explicitTarget ?? resolveDefaultTarget();
    if (!target) {
      return;
    }

    this.activeTarget = target;

    const onPopOrHash = () => {
      const currentRaw = target.location ? readLocationUrl(target.location) : "/";
      this.recordRoute(currentRaw);
    };
    this.onPopOrHash = onPopOrHash;

    target.addEventListener("popstate", onPopOrHash);
    target.addEventListener("hashchange", onPopOrHash);

    if (target.history) {
      const history = target.history;
      this.activeHistory = history;
      this.originalPushState = history.pushState;
      this.originalReplaceState = history.replaceState;

      const origPush = this.originalPushState;
      const origReplace = this.originalReplaceState;

      history.pushState = (data: unknown, unused: string, url?: string | URL | null) => {
        origPush.call(history, data, unused, url);
        this.recordRoute(extractUrlArg(url, target));
      };

      history.replaceState = (data: unknown, unused: string, url?: string | URL | null) => {
        origReplace.call(history, data, unused, url);
        this.recordRoute(extractUrlArg(url, target));
      };
    }

    if (this.recordInitial && target.location) {
      this.recordRoute(readLocationUrl(target.location));
    }
  }

  stop(): void {
    if (this.ctx === null) {
      return;
    }

    if (this.activeTarget && this.onPopOrHash) {
      this.activeTarget.removeEventListener("popstate", this.onPopOrHash);
      this.activeTarget.removeEventListener("hashchange", this.onPopOrHash);
    }

    if (this.activeHistory) {
      if (this.originalPushState) {
        this.activeHistory.pushState = this.originalPushState;
      }
      if (this.originalReplaceState) {
        this.activeHistory.replaceState = this.originalReplaceState;
      }
    }

    this.originalPushState = null;
    this.originalReplaceState = null;
    this.activeHistory = null;
    this.onPopOrHash = null;
    this.activeTarget = null;
    this.lastRoute = null;
    this.ctx = null;
  }
}
