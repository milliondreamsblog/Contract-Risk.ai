import { NextRequest, NextResponse } from 'next/server';
import {
    createSignature,
    getSignaturesByUser,
    deleteSignature
} from '@/lib/services/contractManager.service';
import { requireAuth } from '@/lib/api/auth';
import { safeError } from '@/lib/api/errors';

// GET /api/signatures - List user's signatures
export async function GET() {
    const a = await requireAuth();
    if (a instanceof NextResponse) return a;
    const { userId } = a;

    try {
        const signatures = getSignaturesByUser(userId);
        return NextResponse.json({ success: true, signatures });
    } catch (error) {
        return safeError('fetch signatures', error);
    }
}

// POST /api/signatures - Upload a new signature
export async function POST(request: NextRequest) {
    const a = await requireAuth();
    if (a instanceof NextResponse) return a;
    const { userId } = a;

    try {
        const body = await request.json();
        const { label, imageData } = body;

        if (!label || !imageData) {
            return NextResponse.json(
                { success: false, error: 'Label and imageData are required' },
                { status: 400 }
            );
        }

        // Validate that imageData is a valid base64 image
        if (!imageData.startsWith('data:image/')) {
            return NextResponse.json(
                { success: false, error: 'imageData must be a base64 encoded image' },
                { status: 400 }
            );
        }

        const signature = createSignature({ userId, label, imageData });
        return NextResponse.json({ success: true, signature });

    } catch (error) {
        return safeError('create signature', error);
    }
}

// DELETE /api/signatures - Delete a signature
export async function DELETE(request: NextRequest) {
    const a = await requireAuth();
    if (a instanceof NextResponse) return a;
    const { userId } = a;

    try {
        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json(
                { success: false, error: 'Signature ID is required' },
                { status: 400 }
            );
        }

        const deleted = deleteSignature(id, userId);

        if (!deleted) {
            return NextResponse.json(
                { success: false, error: 'Signature not found' },
                { status: 404 }
            );
        }

        return NextResponse.json({ success: true });

    } catch (error) {
        return safeError('delete signature', error);
    }
}
