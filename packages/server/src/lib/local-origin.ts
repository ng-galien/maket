/**
 * Origin / Host validation for the localhost-only attack surface.
 *
 * Rejects:
 *  - Cross-origin browser requests (CSRF from any visited site)
 *  - DNS-rebinding requests where the Host header points elsewhere
 *
 * Allows:
 *  - Requests with no Origin header (CLI tools, native HTTP clients,
 *    top-level navigations like the OAuth callback)
 *  - Requests where Origin and Host both resolve to a loopback name
 */

import type { NextFunction, Request, Response } from "express";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** Strip optional port / IPv6 brackets from a Host or authority string. */
function hostnameOnly(value: string): string | null {
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("[")) {
		const closeIdx = trimmed.indexOf("]");
		if (closeIdx === -1) return null;
		return trimmed.slice(1, closeIdx);
	}
	const colonIdx = trimmed.lastIndexOf(":");
	return colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

/** True if the given Host: or origin host (with optional port) is loopback. */
export function isLoopbackHost(value: string | undefined | null): boolean {
	if (!value) return false;
	const host = hostnameOnly(value);
	return host !== null && LOCAL_HOSTS.has(host.toLowerCase());
}

/** True if the Origin URL points to a loopback host over http(s). */
export function isLoopbackOrigin(origin: string | undefined | null): boolean {
	if (!origin) return false;
	const url = URL.parse(origin);
	return (
		url !== null &&
		(url.protocol === "http:" || url.protocol === "https:") &&
		isLoopbackHost(url.host)
	);
}

/** Exact scheme (`http:`), hostname, and port match against a loopback Host. */
function isExactLoopbackOrigin(
	host: string | undefined,
	origin: string,
): boolean {
	if (!host) return false;
	const parsedOrigin = URL.parse(origin);
	const parsedHost = URL.parse(`http://${host.trim()}`);
	return (
		parsedOrigin !== null &&
		parsedHost !== null &&
		parsedOrigin.protocol === "http:" &&
		parsedOrigin.origin === parsedHost.origin &&
		isLoopbackHost(parsedOrigin.host)
	);
}

/**
 * Reject browser-initiated requests whose Referer or Fetch Metadata points
 * outside the allowed request context. The global Origin/Host middleware
 * already blocks XHR/fetch from any other origin, but a top-level navigation
 * (`window.open`, `location.href`) carries no Origin header — only Referer
 * and Fetch Metadata.
 *
 * Native HTTP clients (curl, the MCP bridge) send neither header and pass.
 */
function setFetchMetadataVary(res: Response): void {
	res.vary("Sec-Fetch-Dest");
	res.vary("Sec-Fetch-Mode");
	res.vary("Sec-Fetch-Site");
}

function parseRefererOrigin(referer: string): string | null {
	const parsed = URL.parse(referer);
	return parsed && parsed.origin !== "null" ? parsed.origin : null;
}

function checkBrowserContext(
	req: Request,
	res: Response,
	next: NextFunction,
	trustedOrigins: readonly string[],
	tenant: string | null,
): void {
	setFetchMetadataVary(res);
	if (req.headers["sec-fetch-site"] === "cross-site") {
		res.status(403).end();
		return;
	}
	const referer = req.headers.referer;
	if (referer) {
		const origin = parseRefererOrigin(referer);
		if (
			!origin ||
			!isAllowedRequestOrigin(req.headers.host, origin, trustedOrigins, tenant)
		) {
			res.status(403).end();
			return;
		}
	}
	next();
}

export function requireBrowserContext(
	trustedOrigins: readonly string[] = [],
	tenant: string | null = null,
) {
	return (req: Request, res: Response, next: NextFunction): void => {
		checkBrowserContext(req, res, next, trustedOrigins, tenant);
	};
}

/** Explicit external origins only; the built-in loopback policy stays the default. */
export function parseTrustedOrigins(raw: string | undefined): string[] {
	if (!raw) return [];
	const values: unknown = JSON.parse(raw);
	if (!Array.isArray(values))
		throw new Error(
			"MAKET_TRUSTED_ORIGINS must be a JSON array of HTTPS origins",
		);
	for (const value of values) {
		if (typeof value !== "string")
			throw new Error("MAKET_TRUSTED_ORIGINS must contain HTTPS origins");
		const url = URL.parse(value);
		if (
			url?.protocol !== "https:" ||
			url.origin !== value ||
			url.username ||
			url.password ||
			value.includes("*")
		)
			throw new Error(
				"MAKET_TRUSTED_ORIGINS must contain exact canonical HTTPS origins",
			);
	}
	return [...new Set(values as string[])];
}

/** The hostname a tenant is served at. */
export function tenantHostname(tenant: string): string {
	return `${tenant}.localhost`;
}

/** The tenant a Host names, `<tenant>.localhost[:port]`, or null. */
export function hostTenant(host: string | undefined | null): string | null {
	if (!host) return null;
	const hostname = hostnameOnly(host)?.toLowerCase() ?? "";
	return /^([a-z0-9][a-z0-9-]{0,62})\.localhost$/.exec(hostname)?.[1] ?? null;
}

/** True when an Origin URL matches the tenant `tenant` Host (scheme, host, port). */
function isTenantOrigin(
	host: string | undefined,
	origin: string,
	tenant: string,
): boolean {
	if (!host) return false;
	const parsedOrigin = URL.parse(origin);
	const parsedHost = URL.parse(`http://${host.trim()}`);
	return (
		parsedOrigin !== null &&
		parsedHost !== null &&
		parsedOrigin.protocol === "http:" &&
		parsedOrigin.origin === parsedHost.origin &&
		hostTenant(parsedOrigin.host) === tenant
	);
}

/** A trusted HTTPS reverse proxy may preserve its authority or forward
 * loopback Host. A request for a tenant comes from that tenant's host. */
export function isAllowedRequestOrigin(
	host: string | undefined,
	origin: string | undefined,
	trustedOrigins: readonly string[] = [],
	tenant: string | null = null,
): boolean {
	if (tenant !== null)
		return (
			hostTenant(host) === tenant &&
			(!origin || isTenantOrigin(host, origin, tenant))
		);
	if (isLoopbackHost(host) && (!origin || isExactLoopbackOrigin(host, origin)))
		return true;
	return trustedOrigins.some((trusted) => {
		const authority = URL.parse(trusted)?.host;
		if (!authority) return false;
		return origin
			? origin === trusted && (host === authority || isLoopbackHost(host))
			: host === authority;
	});
}
