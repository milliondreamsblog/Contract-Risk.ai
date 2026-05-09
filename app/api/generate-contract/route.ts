import { NextRequest, NextResponse } from 'next/server';
import { generateContractDraft, enhanceContract } from '@/lib/services/contractGenerator.service';
import { requireAuth } from '@/lib/api/auth';
import { checkRateLimit } from '@/lib/api/rateLimit';
import { safeError } from '@/lib/api/errors';

export async function POST(request: NextRequest) {
    const auth = await requireAuth();
    if (auth instanceof NextResponse) return auth;
    const { userId } = auth;

    const rl = checkRateLimit(`generate-contract:${userId}`, 20, 60 * 60 * 1000);
    if (!rl.allowed) {
        return NextResponse.json(
            { success: false, error: 'Rate limit exceeded. Try again later.' },
            { status: 429, headers: { 'Retry-After': String(Math.ceil((rl.resetAt - Date.now()) / 1000)) } }
        );
    }

    try {
        const body = await request.json();
        const { prompt, templateId, action, existingContent, clauseText } = body;

        if (action === 'enhance' && existingContent && clauseText) {
            // Enhance existing contract with a clause
            const enhanced = await enhanceContract(existingContent, clauseText);
            return NextResponse.json({
                success: true,
                content: enhanced
            });
        }

        if (!prompt) {
            return NextResponse.json(
                { success: false, error: 'Prompt is required' },
                { status: 400 }
            );
        }

        const result = await generateContractDraft(prompt, templateId);

        return NextResponse.json({
            success: true,
            ...result
        });

    } catch (error) {
        return safeError('generate contract', error);
    }
}
