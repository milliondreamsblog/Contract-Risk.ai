import { NextResponse } from "next/server";

export function safeError(action: string, error: unknown, status = 500): NextResponse {
    console.error(`[API] ${action} failed:`, error);
    return NextResponse.json(
        { success: false, error: `Failed to ${action}` },
        { status }
    );
}
