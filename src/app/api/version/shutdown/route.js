import { NextResponse } from "next/server";

// Shutdown the proxy process
export async function POST() {
  const response = NextResponse.json({ success: true, message: "Shutting down..." });

  setTimeout(() => process.exit(0), 500);

  return response;
}
