import { PARAMETERIZED_ROUTE_RE } from "./invariants.js";
import type { ParameterizedRoute } from "../types.js";

const REDACTED_ROUTE: ParameterizedRoute = "/:redacted_route";
const UUID_SEGMENT_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS_SEGMENT_RE = /^\d+$/;
const HEX_HASH_SEGMENT_RE = /^[0-9a-f]{16,}$/i;
const JWT_SEGMENT_RE = /^eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const LONG_TOKEN_SEGMENT_RE = /^[A-Za-z0-9_-]{24,}$/;
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._~:-]+$/;

function stripToPathname(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return "/";
  }

  let pathnamePart = trimmed;
  let hashPart = "";

  // Strip scheme + authority (including user:pass@ credentials) when present.
  const schemeMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.exec(trimmed);
  if (schemeMatch !== null) {
    try {
      const parsed = new URL(trimmed);
      pathnamePart = parsed.pathname;
      hashPart = parsed.hash;
    } catch {
      const afterScheme = trimmed.slice(schemeMatch[0].length);
      const slashIndex = afterScheme.indexOf("/");
      const hashIndex = afterScheme.indexOf("#");
      if (slashIndex === -1) {
        pathnamePart = "/";
        hashPart = hashIndex === -1 ? "" : afterScheme.slice(hashIndex);
      } else if (hashIndex !== -1 && hashIndex < slashIndex) {
        pathnamePart = "/";
        hashPart = afterScheme.slice(hashIndex);
      } else {
        const pathAndRest = afterScheme.slice(slashIndex);
        const innerHashIdx = pathAndRest.indexOf("#");
        if (innerHashIdx === -1) {
          pathnamePart = pathAndRest;
        } else {
          pathnamePart = pathAndRest.slice(0, innerHashIdx);
          hashPart = pathAndRest.slice(innerHashIdx);
        }
      }
    }
  } else {
    const hashIndex = trimmed.indexOf("#");
    if (hashIndex !== -1) {
      pathnamePart = trimmed.slice(0, hashIndex);
      hashPart = trimmed.slice(hashIndex);
    }
  }

  let candidate: string;
  if (hashPart.startsWith("#/")) {
    candidate = hashPart.slice(1);
  } else if (hashPart.startsWith("#!/")) {
    candidate = hashPart.slice(2);
  } else {
    candidate = pathnamePart;
  }

  // Strip query string and any secondary fragment strictly.
  const queryIndex = candidate.indexOf("?");
  if (queryIndex !== -1) {
    candidate = candidate.slice(0, queryIndex);
  }
  const secondaryHashIndex = candidate.indexOf("#");
  if (secondaryHashIndex !== -1) {
    candidate = candidate.slice(0, secondaryHashIndex);
  }

  // Collapse duplicate slashes and ensure leading slash.
  if (!candidate.startsWith("/")) {
    candidate = `/${candidate}`;
  }
  candidate = candidate.replace(/\/{2,}/g, "/");

  if (candidate.length > 1 && candidate.endsWith("/")) {
    candidate = candidate.slice(0, -1);
  }

  return candidate;
}

function matchRoutePattern(pathname: string, pattern: string): ParameterizedRoute | null {
  const normPattern = stripToPathname(pattern);
  const pathSegments = pathname.split("/");
  const patternSegments = normPattern.split("/");

  if (pathSegments.length !== patternSegments.length) {
    return null;
  }

  for (let i = 0; i < patternSegments.length; i += 1) {
    const pSeg = patternSegments[i] ?? "";
    const actualSeg = pathSegments[i] ?? "";
    if (pSeg.startsWith(":") && pSeg.length > 1) {
      if (actualSeg.length === 0) {
        return null;
      }
      continue;
    }
    if (pSeg !== actualSeg) {
      return null;
    }
  }

  return normPattern;
}

function parameterizeSegment(segment: string): string {
  if (segment.length === 0) {
    return "";
  }
  if (segment.startsWith(":") && /^:[a-zA-Z0-9_]+$/.test(segment)) {
    return segment;
  }
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }

  if (decoded.includes("@")) {
    return ":email";
  }
  if (UUID_SEGMENT_RE.test(decoded)) {
    return ":uuid";
  }
  if (DIGITS_SEGMENT_RE.test(decoded)) {
    return ":id";
  }
  if (HEX_HASH_SEGMENT_RE.test(decoded)) {
    return ":hash";
  }
  if (JWT_SEGMENT_RE.test(decoded) || LONG_TOKEN_SEGMENT_RE.test(decoded)) {
    return ":token";
  }
  if (!SAFE_SEGMENT_RE.test(segment)) {
    return ":segment";
  }
  return segment;
}

export function sanitizeRoute(
  rawUrl: string,
  routePatterns?: readonly string[],
): ParameterizedRoute {
  const pathname = stripToPathname(rawUrl);

  if (routePatterns && routePatterns.length > 0) {
    for (const pattern of routePatterns) {
      const matched = matchRoutePattern(pathname, pattern);
      if (matched !== null && PARAMETERIZED_ROUTE_RE.test(matched)) {
        return matched;
      }
    }
  }

  if (pathname === "/") {
    return "/";
  }

  const sanitized = pathname
    .split("/")
    .map((segment, index) => (index === 0 ? "" : parameterizeSegment(segment)))
    .join("/");

  if (!PARAMETERIZED_ROUTE_RE.test(sanitized)) {
    return REDACTED_ROUTE;
  }

  return sanitized;
}
