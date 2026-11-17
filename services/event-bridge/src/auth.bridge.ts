import { Request, Response } from "express";

// Aviator-crash auth: ?cert=<token> in URL query parameter
export const parseAviatorCert = (query: any): string | null => {
  try {
    const params = new URLSearchParams(query.cert as string);
    return params.get("cert");
  } catch {
    return null;
  }
};

// Map aviator token to gaming platform user format
export const verifyAviatorToken = (token: string): any | null => {
  if (!token || token.length < 10) return null;

  // Simple token validation - in production use proper JWT verification
  // with the service token secret
  if (token.startsWith("cert-") || token.startsWith("cert-")) {
    // Simulated aviator token format
    return {
      userId: token.replace("cert-", ""),
      userType: "aviator",
      issuedAt: Date.now(),
    };
  }

  // Try as plain token
  if (token.length >= 20) {
    return {
      userId: token.substring(0, 20),
      userType: "mapped",
      issuedAt: Date.now(),
    };
  }

  return null;
};