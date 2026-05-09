import { NextRequest, NextResponse } from 'next/server';
import {
    createContract,
    getContractsByUser,
    getContractById,
    updateContract,
    deleteContract,
    getTemplates,
    getClauses,
    getClauseCategories,
    getTemplateCategories
} from '@/lib/services/contractManager.service';
import { requireAuth } from '@/lib/api/auth';
import { safeError } from '@/lib/api/errors';

// GET /api/contracts - List contracts, templates, or clauses
export async function GET(request: NextRequest) {
    const a = await requireAuth();
    if (a instanceof NextResponse) return a;
    const { userId } = a;

    try {
        const { searchParams } = new URL(request.url);
        const type = searchParams.get('type') || 'contracts';
        const category = searchParams.get('category') || undefined;
        const id = searchParams.get('id');

        switch (type) {
            case 'contracts':
                if (id) {
                    const contract = getContractById(id, userId);
                    if (!contract) {
                        return NextResponse.json(
                            { success: false, error: 'Contract not found' },
                            { status: 404 }
                        );
                    }
                    return NextResponse.json({ success: true, contract });
                }
                const contracts = getContractsByUser(userId);
                return NextResponse.json({ success: true, contracts });

            case 'templates':
                const templates = getTemplates(category);
                const templateCategories = getTemplateCategories();
                return NextResponse.json({ success: true, templates, categories: templateCategories });

            case 'clauses':
                const clauses = getClauses(category);
                const clauseCategories = getClauseCategories();
                return NextResponse.json({ success: true, clauses, categories: clauseCategories });

            default:
                return NextResponse.json(
                    { success: false, error: 'Invalid type' },
                    { status: 400 }
                );
        }

    } catch (error) {
        return safeError('fetch data', error);
    }
}

// POST /api/contracts - Create a new contract/draft
export async function POST(request: NextRequest) {
    const a = await requireAuth();
    if (a instanceof NextResponse) return a;
    const { userId } = a;

    try {
        const body = await request.json();
        const { title, content, status, templateId } = body;

        if (!title || !content) {
            return NextResponse.json(
                { success: false, error: 'Title and content are required' },
                { status: 400 }
            );
        }

        const contract = createContract({
            userId,
            title,
            content,
            status: status || 'draft',
            templateId
        });

        return NextResponse.json({ success: true, contract });

    } catch (error) {
        return safeError('create contract', error);
    }
}

// PUT /api/contracts - Update a contract
export async function PUT(request: NextRequest) {
    const a = await requireAuth();
    if (a instanceof NextResponse) return a;
    const { userId } = a;

    try {
        const body = await request.json();
        const { id, title, content, status } = body;

        if (!id) {
            return NextResponse.json(
                { success: false, error: 'Contract ID is required' },
                { status: 400 }
            );
        }

        const updated = updateContract(id, userId, { title, content, status });

        if (!updated) {
            return NextResponse.json(
                { success: false, error: 'Contract not found' },
                { status: 404 }
            );
        }

        return NextResponse.json({ success: true, contract: updated });

    } catch (error) {
        return safeError('update contract', error);
    }
}

// DELETE /api/contracts - Delete a contract
export async function DELETE(request: NextRequest) {
    const a = await requireAuth();
    if (a instanceof NextResponse) return a;
    const { userId } = a;

    try {
        const { searchParams } = new URL(request.url);
        const id = searchParams.get('id');

        if (!id) {
            return NextResponse.json(
                { success: false, error: 'Contract ID is required' },
                { status: 400 }
            );
        }

        const deleted = deleteContract(id, userId);

        if (!deleted) {
            return NextResponse.json(
                { success: false, error: 'Contract not found' },
                { status: 404 }
            );
        }

        return NextResponse.json({ success: true });

    } catch (error) {
        return safeError('delete contract', error);
    }
}
