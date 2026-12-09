import { NextResponse, type NextRequest } from "next/server";
import { isAllowedHost } from "@/lib/local-host";

/**
 * CartFlow is a local/private tool. Reject any request whose Host header is not loopback.
 * Protects against accidental LAN exposure and DNS-rebinding attacks from web pages.
 */
export function proxy(request: NextRequest) {
  if (!isAllowedHost(request.headers.get("host"))) {
    return new NextResponse("CartFlow: local access only.", { status: 403 });
  }
  return NextResponse.next();
}

export const config = {
  // /api/pdf-upload and /api/image-upload are excluded because the proxy would buffer (and cap at 10MB) the request body.
  // Those routes perform the same host check itself.
  matcher: ["/((?!api/pdf-upload|api/image-upload).*)"],
};
