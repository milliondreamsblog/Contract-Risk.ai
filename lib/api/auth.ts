import { auth } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

/**
 * Resolves the Clerk-authenticated user. Returns either `{ userId }` for
 * an authenticated request, or a 401 `NextResponse` to short-circuit the
 * handler.
 *
 * Usage:
 *   const a = await requireAuth();
 *   if (a instanceof NextResponse) return a;
 *   const { userId } = a;
 */
export async function requireAuth(): Promise<{ userId: string } | NextResponse> {
    const { userId } = await auth();
    if (!userId) {
        return NextResponse.json(
            { success: false, error: "Unauthorized" },
            { status: 401 }
        );
    }
    return { userId };
}
