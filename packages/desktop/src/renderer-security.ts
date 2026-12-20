export interface TrustedRendererUrls {
  runtimeReady: boolean;
  runtimeUrl: string;
  setupUrl: string;
}

export interface TrustedIpcSender extends TrustedRendererUrls {
  sender: unknown;
  expectedSender: unknown;
  senderFrame: unknown;
  mainFrame: unknown;
  senderFrameUrl: string;
}

export function isTrustedRendererUrl(candidate: string, trusted: TrustedRendererUrls): boolean {
  const candidateUrl = URL.parse(candidate);
  if (!candidateUrl) return false;

  if (trusted.runtimeReady) {
    const runtimeUrl = URL.parse(trusted.runtimeUrl);
    if (
      runtimeUrl &&
      candidateUrl.origin !== "null" &&
      runtimeUrl.origin !== "null" &&
      candidateUrl.origin === runtimeUrl.origin
    ) {
      return true;
    }
  }

  const setupUrl = URL.parse(trusted.setupUrl);
  return Boolean(
    setupUrl &&
      candidateUrl.protocol === "file:" &&
      setupUrl.protocol === "file:" &&
      candidateUrl.host === setupUrl.host &&
      candidateUrl.pathname === setupUrl.pathname,
  );
}

export function isTrustedIpcSender(candidate: TrustedIpcSender): boolean {
  return Boolean(
    candidate.expectedSender &&
      candidate.sender === candidate.expectedSender &&
      candidate.senderFrame &&
      candidate.senderFrame === candidate.mainFrame &&
      isTrustedRendererUrl(candidate.senderFrameUrl, candidate),
  );
}

export function shouldOpenInExternalBrowser(candidate: string, runtimeUrl: string | null): boolean {
  const candidateUrl = URL.parse(candidate);
  if (!candidateUrl) return false;
  if (candidateUrl.protocol === "https:") return true;

  const parsedRuntimeUrl = runtimeUrl ? URL.parse(runtimeUrl) : null;
  return Boolean(
    parsedRuntimeUrl &&
      candidateUrl.origin !== "null" &&
      parsedRuntimeUrl.origin !== "null" &&
      candidateUrl.origin === parsedRuntimeUrl.origin,
  );
}
